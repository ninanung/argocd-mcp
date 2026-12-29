import { AuthError } from "@/errors.js";
import type { AuthProvider } from "@/interfaces/auth.js";
import { decodeJwt, describeExpiry, getUserLabel, secondsLeft } from "@/jwt.js";

/** A token from the instances file: an API key, a project token, or one copied from elsewhere. */
export class StaticTokenAuth implements AuthProvider {
  readonly kind = "token";
  private readonly token: string;

  constructor(token: string) {
    this.token = token;
  }

  async getToken(): Promise<string> {
    return this.token;
  }

  async renew(): Promise<string> {
    const reason =
      secondsLeft(this.token) <= 0
        ? `The configured token ${describeExpiry(this.token)}.`
        : "Argo CD refused the configured token. It may have been revoked, or belong to another server.";
    throw new AuthError(`${reason} Replace "token" in the instances file, or remove it to sign in through the browser.`);
  }

  describe(): string {
    return `${describeKind(this.token)}, ${describeExpiry(this.token)}`;
  }
}

function describeKind(token: string): string {
  const claims = decodeJwt(token);
  if (!claims) return "token";
  if (claims.iss !== "argocd") return `SSO token of ${getUserLabel(token)}`;
  const subject = claims.sub ?? "";
  if (subject.startsWith("proj:")) return `project token ${subject.slice("proj:".length)}`;
  const [account, capability] = subject.split(":");
  return capability === "apiKey" ? `API key of account ${account}` : `sign-in token of account ${account}`;
}
