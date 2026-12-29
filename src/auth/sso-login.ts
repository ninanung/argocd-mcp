import { waitFor } from "@/async.js";
import { LoginFlow } from "@/auth/login-flow.js";
import { discoverSso, GrantRefusedError, refreshTokens } from "@/auth/oidc.js";
import type { SessionStore, StoredSession } from "@/auth/session-store.js";
import type { AuthProvider, AuthRequest } from "@/interfaces/auth.js";
import { describeExpiry, getUserLabel, secondsLeft } from "@/jwt.js";

const RENEW_BEFORE_SEC = 60;

/** Signs in through the browser once, then renews the session until the server refuses to. */
export class SsoAuth implements AuthProvider {
  readonly kind = "sso";
  private readonly url: string;
  private readonly store: SessionStore;
  private readonly loginFlow: LoginFlow;
  private refreshing: Promise<StoredSession | null> | null = null;

  constructor(url: string, store: SessionStore) {
    this.url = url;
    this.store = store;
    this.loginFlow = new LoginFlow(url, store);
  }

  async getToken({ signal }: AuthRequest = {}): Promise<string> {
    const session = this.store.read(this.url);
    if (session && secondsLeft(session.idToken) > RENEW_BEFORE_SEC) return session.idToken;
    return this.replace(session?.idToken ?? null, signal);
  }

  async renew(rejectedToken: string, { signal }: AuthRequest = {}): Promise<string> {
    return this.replace(rejectedToken, signal);
  }

  /** Opens the sign-in page even while a session is valid, for example to switch users. */
  async signInAgain(signal?: AbortSignal): Promise<void> {
    this.allowSignIn();
    await this.loginFlow.signIn(signal);
  }

  /** The user asked to sign in, so a page that was left unfinished may be opened again. */
  allowSignIn(): void {
    this.loginFlow.reset();
  }

  describe(): string {
    const session = this.store.read(this.url);
    if (!session) return "SSO, not signed in yet; the browser opens on first use";
    const next = session.refreshToken ? "renewed automatically" : "then the browser opens to sign in again";
    return `SSO, signed in as ${getUserLabel(session.idToken)}, ${describeExpiry(session.idToken)}, ${next}`;
  }

  private async replace(oldToken: string | null, signal?: AbortSignal): Promise<string> {
    // Not tied to the signal: a refresh token works once, so a started refresh has to be finished and saved.
    this.refreshing ??= this.refresh(oldToken).finally(() => {
      this.refreshing = null;
    });
    const session = (await waitFor(this.refreshing, signal)) ?? (await this.loginFlow.signIn(signal));
    return session.idToken;
  }

  /** Null when only a new sign-in can help. */
  private async refresh(oldToken: string | null): Promise<StoredSession | null> {
    const stored = this.store.read(this.url);
    if (!stored || isReplacement(stored, oldToken)) return stored;
    if (!stored.refreshToken) return null;

    const sso = await discoverSso(this.url);
    return this.store.withLock(this.url, async () => {
      const current = this.store.read(this.url);
      if (!current || isReplacement(current, oldToken)) return current;
      if (!current.refreshToken || current.issuer !== sso.issuer) return null;
      try {
        const tokens = await refreshTokens(sso, current.refreshToken);
        const renewed = { ...current, idToken: tokens.idToken, refreshToken: tokens.refreshToken ?? current.refreshToken };
        this.store.write(renewed);
        return renewed;
      } catch (err) {
        if (!(err instanceof GrantRefusedError)) throw err;
        return this.afterRefusal(current, oldToken);
      }
    });
  }

  private afterRefusal(used: StoredSession, oldToken: string | null): StoredSession | null {
    const latest = this.store.read(this.url);
    if (latest && isReplacement(latest, oldToken)) return latest;
    this.store.write({ ...used, refreshToken: null });
    return null;
  }
}

function isReplacement(session: StoredSession, oldToken: string | null): boolean {
  return session.idToken !== oldToken && secondsLeft(session.idToken) > RENEW_BEFORE_SEC;
}
