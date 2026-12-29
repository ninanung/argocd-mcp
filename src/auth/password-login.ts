import { waitFor } from "@/async.js";
import { AuthError } from "@/errors.js";
import { ensureOk, readJson, send, toApiError } from "@/http.js";
import type { AuthProvider, AuthRequest } from "@/interfaces/auth.js";
import { describeExpiry, secondsLeft } from "@/jwt.js";

const RENEW_BEFORE_SEC = 60;

/** Signs in with an account that was created inside Argo CD. */
export class PasswordAuth implements AuthProvider {
  readonly kind = "password";
  private readonly url: string;
  private readonly username: string;
  private readonly password: string;
  private token: string | null = null;
  private pending: Promise<string> | null = null;
  private refusal: string | null = null;

  constructor(url: string, username: string, password: string) {
    this.url = url;
    this.username = username;
    this.password = password;
  }

  async getToken({ signal }: AuthRequest = {}): Promise<string> {
    if (this.token && secondsLeft(this.token) > RENEW_BEFORE_SEC) return this.token;
    return this.signIn(signal);
  }

  async renew(rejectedToken: string, { signal }: AuthRequest = {}): Promise<string> {
    if (this.token && this.token !== rejectedToken) return this.token;
    return this.signIn(signal);
  }

  describe(): string {
    const account = `username and password of account ${this.username}`;
    if (this.refusal) return `${account}, refused by the server`;
    return this.token ? `${account}, ${describeExpiry(this.token)}` : `${account}, not signed in yet`;
  }

  private async signIn(signal?: AbortSignal): Promise<string> {
    if (this.refusal) throw new AuthError(this.refusal);
    this.pending ??= this.requestToken().finally(() => {
      this.pending = null;
    });
    return waitFor(this.pending, signal);
  }

  private async requestToken(): Promise<string> {
    const endpoint = `${this.url}/api/v1/session`;
    const response = await send(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: this.username, password: this.password }),
    });
    if (response.status === 401) {
      // Argo CD blocks an account for minutes after a few wrong passwords, so this is not retried.
      this.refusal = [
        `Argo CD refused the username or password of "${this.username}" (${(await toApiError(response, endpoint)).message}).`,
        "It will not be tried again until they are corrected in the instances file or argocd-mcp restarts.",
        "Only accounts created inside Argo CD can sign in this way. With a company (SSO or directory) account, remove both fields to sign in through the browser.",
      ].join(" ");
      throw new AuthError(this.refusal);
    }
    const body = (await readJson(await ensureOk(response, endpoint), endpoint)) as { token?: unknown };
    if (typeof body.token !== "string") throw new AuthError("Argo CD accepted the password but sent no token.");
    this.token = body.token;
    return this.token;
  }
}
