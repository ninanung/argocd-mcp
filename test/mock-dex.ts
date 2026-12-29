// Stand-in for Dex v2.41, which Argo CD v3.0 bundles. Copied from the real sources:
//  - it keeps one refresh token per user+client, rotates it on use, and forgets everything on restart
//  - the CLI client accepts only its registered redirect addresses
import { createHash, randomUUID } from "node:crypto";
import type http from "node:http";
import { sendJson, signToken } from "./mock-http.ts";
import type { Json } from "./mock-http.ts";

const CLI_CLIENT = "argo-cd-cli";
const CLI_REDIRECTS = ["http://localhost", "http://localhost:8085/auth/callback"];

interface PendingLogin {
  challenge: string;
  redirect: string;
  nonce: string | null;
  scope: string;
}

export class MockDex {
  issuer = "";
  signingKey = randomUUID();
  idTokenTtlSec = 24 * 3600;
  user = "user@example.com";
  /** null: the user completes the login right away. */
  loginError: string | null = null;
  tokenEndpointStatus = 200;
  loginCount = 0;
  refreshCount = 0;

  private codes = new Map<string, PendingLogin>();
  private refreshTokens = new Map<string, string>();

  /** Dex keeps its state in memory: a restart drops refresh tokens and signing keys. */
  restart(): void {
    this.signingKey = randomUUID();
    this.refreshTokens.clear();
    this.codes.clear();
  }

  issueToken(ttlSec = this.idTokenTtlSec, nonce: string | null = null): string {
    const now = Math.floor(Date.now() / 1000);
    return signToken(this.signingKey, {
      iss: this.issuer,
      sub: "CgR1c2Vy",
      aud: CLI_CLIENT,
      iat: now,
      exp: now + ttlSec,
      ...(nonce ? { nonce } : {}),
      jti: randomUUID(),
      email: this.user,
      groups: ["developers"],
      name: "Test User",
      federated_claims: { connector_id: "github", user_id: "test.user" },
    });
  }

  handle(method: string, res: http.ServerResponse, path: string, query: URLSearchParams, body: string): void {
    if (path === "/api/dex/.well-known/openid-configuration") {
      return sendJson(res, 200, {
        issuer: this.issuer,
        authorization_endpoint: `${this.issuer}/auth`,
        token_endpoint: `${this.issuer}/token`,
        scopes_supported: ["openid", "email", "groups", "profile", "offline_access"],
        code_challenge_methods_supported: ["S256", "plain"],
      });
    }
    if (path === "/api/dex/auth") return this.handleAuthorize(res, query);
    if (path === "/api/dex/token" && method === "POST") return this.handleToken(res, new URLSearchParams(body));
    sendJson(res, 404, { error: "not found" });
  }

  private handleAuthorize(res: http.ServerResponse, query: URLSearchParams): void {
    const redirect = query.get("redirect_uri") ?? "";
    if (query.get("client_id") !== CLI_CLIENT || !CLI_REDIRECTS.includes(redirect)) {
      res.writeHead(400, { "Content-Type": "text/html" });
      res.end("Unregistered redirect_uri");
      return;
    }
    const target = new URL(redirect);
    target.searchParams.set("state", query.get("state") ?? "");
    if (this.loginError) {
      target.searchParams.set("error", this.loginError);
      target.searchParams.set("error_description", "Login was refused");
    } else {
      const code = randomUUID();
      this.codes.set(code, { challenge: query.get("code_challenge") ?? "", redirect, nonce: query.get("nonce"), scope: query.get("scope") ?? "" });
      target.searchParams.set("code", code);
    }
    res.writeHead(303, { Location: target.toString() });
    res.end();
  }

  private handleToken(res: http.ServerResponse, form: URLSearchParams): void {
    if (this.tokenEndpointStatus === 500) {
      // Argo CD's proxy hides Dex errors behind a redirect to its login page.
      res.writeHead(303, { Location: "/login?has_sso_error=true", "Content-Length": "0" });
      return void res.end();
    }
    if (this.tokenEndpointStatus !== 200) return sendJson(res, this.tokenEndpointStatus, { error: "server_error" });
    if (form.get("client_id") !== CLI_CLIENT) return sendJson(res, 401, { error: "invalid_client", error_description: "Invalid client credentials." });

    if (form.get("grant_type") === "authorization_code") {
      const entry = this.codes.get(form.get("code") ?? "");
      this.codes.delete(form.get("code") ?? "");
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (!entry || entry.redirect !== form.get("redirect_uri") || entry.challenge !== challenge) {
        return sendJson(res, 400, { error: "invalid_grant", error_description: "Invalid code_verifier." });
      }
      this.loginCount++;
      return sendJson(res, 200, this.createTokens(entry.scope.split(" ").includes("offline_access"), entry.nonce));
    }
    if (form.get("grant_type") === "refresh_token") {
      if (this.refreshTokens.get(this.user) !== form.get("refresh_token")) {
        return sendJson(res, 400, { error: "invalid_request", error_description: "Refresh token is invalid or has already been claimed by another client." });
      }
      this.refreshCount++;
      return sendJson(res, 200, this.createTokens(true, null));
    }
    sendJson(res, 400, { error: "unsupported_grant_type" });
  }

  private createTokens(offline: boolean, nonce: string | null): Json {
    const tokens: Json = { access_token: randomUUID(), token_type: "bearer", expires_in: this.idTokenTtlSec, id_token: this.issueToken(this.idTokenTtlSec, nonce) };
    if (offline) {
      const refresh = randomUUID();
      this.refreshTokens.set(this.user, refresh);
      tokens.refresh_token = refresh;
    }
    return tokens;
  }
}
