import { sleep, waitFor } from "@/async.js";
import { openBrowser } from "@/auth/browser.js";
import { CallbackServer } from "@/auth/callback-server.js";
import { createLoginRequest, discoverSso, exchangeCode } from "@/auth/oidc.js";
import type { LoginRequest, SsoConfig } from "@/auth/oidc.js";
import type { SessionStore, StoredSession } from "@/auth/session-store.js";
import { AuthError, errorMessage } from "@/errors.js";
import { formatDuration } from "@/format.js";
import type { LoginTiming, UnfinishedLogin } from "@/interfaces/login-flow.js";
import { secondsLeft } from "@/jwt.js";
import { logger } from "@/logger.js";
import { fetchUserInfo } from "@/user-info.js";

const DEFAULT_TIMING: LoginTiming = { pageValidMs: 5 * 60_000, toolWaitMs: 2 * 60_000 };
const PORT_RETRY_MS = 1_000;
const POLL_MS = 250;
const PORT_BUSY =
  "Port 8085 is in use, and Argo CD sends the sign-in result only to that port. Finish the sign-in that is open in another program, or close the program that uses the port, then try again.";

let queue: Promise<unknown> = Promise.resolve();

/** Every instance needs the same callback port, so sign-ins take turns. */
function takeTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = queue.then(work);
  queue = turn.catch(() => undefined);
  return turn;
}

/** Browser sign-in for one server. Calls that arrive while a page is open share it. */
export class LoginFlow {
  private readonly url: string;
  private readonly store: SessionStore;
  private readonly timing: LoginTiming;
  private pending: Promise<StoredSession> | null = null;
  private progress = "";
  private browserFailed = false;
  private unfinished: UnfinishedLogin | null = null;

  constructor(url: string, store: SessionStore, timing = DEFAULT_TIMING) {
    this.url = url;
    this.store = store;
    this.timing = timing;
  }

  /** Allows a new page after one was left unfinished. */
  reset(): void {
    this.unfinished = null;
  }

  async signIn(signal?: AbortSignal): Promise<StoredSession> {
    if (!this.pending) {
      if (this.unfinished && this.unfinished.session === this.currentToken()) throw new AuthError(this.unfinished.reason);
      this.pending = this.start().finally(() => {
        this.pending = null;
      });
      this.pending.catch(() => undefined);
    }
    return this.waitAwhile(this.pending, signal);
  }

  private async waitAwhile(login: Promise<StoredSession>, signal?: AbortSignal): Promise<StoredSession> {
    const deadline = Date.now() + this.timing.toolWaitMs;
    while (Date.now() < deadline && !this.browserFailed) {
      const session = await waitFor(Promise.race([login, sleep(POLL_MS, null)]), signal);
      if (session) return session;
    }
    throw new AuthError(this.progress);
  }

  private async start(): Promise<StoredSession> {
    const previous = this.currentToken();
    this.browserFailed = false;
    this.progress = "Another sign-in is open. Finish it first, then try again.";
    const sso = await discoverSso(this.url);
    return takeTurn(() => this.openPage(sso, previous));
  }

  private async openPage(sso: SsoConfig, previous: string | null): Promise<StoredSession> {
    const deadline = Date.now() + this.timing.pageValidMs;
    for (;;) {
      const server = await CallbackServer.open();
      try {
        // Checked once the port is free: whoever used it before has saved the session by then.
        const shared = this.store.read(this.url);
        if (shared && shared.idToken !== previous && secondsLeft(shared.idToken) > 0) return shared;
        if (server) return await this.waitForUser(sso, server);
      } finally {
        server?.close();
      }
      this.progress = PORT_BUSY;
      if (Date.now() > deadline) throw new AuthError(PORT_BUSY);
      await sleep(PORT_RETRY_MS);
    }
  }

  private async waitForUser(sso: SsoConfig, server: CallbackServer): Promise<StoredSession> {
    const login = createLoginRequest(sso);
    const answer = server.waitForLogin(login.state, this.timing.pageValidMs);
    this.progress = `The Argo CD sign-in page is open in the browser. Ask the user to sign in there, then repeat this call. If no page opened, open this address on the computer that runs argocd-mcp: ${login.url}`;
    void openBrowser(login.url).then((opened) => {
      this.browserFailed = !opened;
      if (!opened) logger.warn("could not open a browser for the sign-in page");
    });

    const callback = await answer;
    if (!callback) {
      const waited = formatDuration(this.timing.pageValidMs / 1000);
      throw this.giveUp(`The Argo CD sign-in page was open for ${waited} but nobody signed in.`);
    }
    try {
      const session = await this.redeem(sso, login, callback.params);
      await callback.respond(true, "Signed in to Argo CD. You can close this tab.");
      return session;
    } catch (err) {
      await callback.respond(false, `Sign-in failed. ${errorMessage(err)}`);
      throw this.giveUp(`The last Argo CD sign-in failed: ${errorMessage(err)}`);
    }
  }

  private redeem(sso: SsoConfig, login: LoginRequest, params: URLSearchParams): Promise<StoredSession> {
    const code = params.get("code");
    if (!code) {
      throw new AuthError(params.get("error_description") ?? params.get("error") ?? "The SSO server gave no reason.");
    }
    return this.store.withLock(this.url, async () => {
      const tokens = await exchangeCode(sso, login, code);
      if (!(await fetchUserInfo(this.url, tokens.idToken))) throw new AuthError("Argo CD did not accept the new session.");
      const session: StoredSession = { url: this.url, issuer: sso.issuer, ...tokens };
      this.store.write(session);
      return session;
    });
  }

  private giveUp(reason: string): AuthError {
    const message = `${reason} Call the login tool to open the page again.`;
    this.unfinished = { reason: message, session: this.currentToken() };
    return new AuthError(message);
  }

  private currentToken(): string | null {
    return this.store.read(this.url)?.idToken ?? null;
  }
}
