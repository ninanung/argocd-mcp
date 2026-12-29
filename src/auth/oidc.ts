import { createHash, randomBytes } from "node:crypto";
import { REDIRECT_URI } from "@/auth/callback-server.js";
import { AuthError } from "@/errors.js";
import { fetchJson, readJson, send, toApiError } from "@/http.js";
import type {
  ClusterSettings,
  DiscoveryDocument,
  LoginRequest,
  SsoConfig,
  TokenResponse,
  TokenSet,
} from "@/interfaces/oidc.js";
export type { LoginRequest, SsoConfig, TokenSet } from "@/interfaces/oidc.js";
import { decodeJwt } from "@/jwt.js";
import { isSafeForCredentials } from "@/safe-url.js";

// The public client that Argo CD registers in its bundled Dex for command line tools.
const CLIENT_ID = "argo-cd-cli";
const SCOPES = ["openid", "profile", "email", "groups", "federated:id"];

/** The code or refresh token itself was refused, so repeating the request cannot help. */
export class GrantRefusedError extends AuthError {}

export async function discoverSso(baseUrl: string): Promise<SsoConfig> {
  const settings = (await fetchJson(`${baseUrl}/api/v1/settings`)) as ClusterSettings;
  if (!settings.dexConfig?.connectors?.length || !settings.url) throw new AuthError(describeMissingSso(settings));

  const issuer = `${settings.url.replace(/\/+$/, "")}/api/dex`;
  const discovery = (await fetchJson(`${issuer}/.well-known/openid-configuration`)) as DiscoveryDocument;
  const { authorization_endpoint: authorizationEndpoint, token_endpoint: tokenEndpoint } = discovery;
  if (discovery.issuer !== issuer || !authorizationEndpoint || !tokenEndpoint) {
    throw new AuthError(`The SSO settings of ${baseUrl} do not match: expected issuer ${issuer}, got ${discovery.issuer ?? "none"}.`);
  }
  assertTrusted([issuer, authorizationEndpoint, tokenEndpoint], baseUrl);

  const offline = discovery.scopes_supported?.includes("offline_access") ?? true;
  return { issuer, authorizationEndpoint, tokenEndpoint, scope: [...SCOPES, ...(offline ? ["offline_access"] : [])].join(" ") };
}

export function createLoginRequest(sso: SsoConfig): LoginRequest {
  const [state, nonce, verifier] = [randomToken(), randomToken(), randomToken()];
  const url = new URL(sso.authorizationEndpoint);
  url.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: sso.scope,
    state,
    nonce,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return { url: url.toString(), state, nonce, verifier };
}

export async function exchangeCode(sso: SsoConfig, login: LoginRequest, code: string): Promise<TokenSet> {
  const tokens = await requestTokens(sso, {
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT_URI,
    code_verifier: login.verifier,
  });
  if (decodeJwt(tokens.idToken)?.nonce !== login.nonce) {
    throw new AuthError("The SSO server answered with a token for a different sign-in.");
  }
  return tokens;
}

export function refreshTokens(sso: SsoConfig, refreshToken: string): Promise<TokenSet> {
  return requestTokens(sso, { grant_type: "refresh_token", refresh_token: refreshToken });
}

async function requestTokens(sso: SsoConfig, form: Record<string, string>): Promise<TokenSet> {
  const response = await send(sso.tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...form }).toString(),
  });
  if (response.status === 400 || response.status === 401) {
    throw new GrantRefusedError((await toApiError(response, sso.tokenEndpoint)).message);
  }
  // Argo CD replaces an internal Dex error (such as an unreachable directory) with a redirect to its login page.
  if (!response.ok) {
    throw new AuthError(
      `The SSO server could not issue a token (HTTP ${response.status}). This is usually temporary; try again shortly, and call the login tool if it keeps failing.`
    );
  }
  return parseTokens(sso, (await readJson(response, sso.tokenEndpoint)) as TokenResponse);
}

function parseTokens(sso: SsoConfig, body: TokenResponse): TokenSet {
  const idToken = typeof body.id_token === "string" ? body.id_token : "";
  const claims = decodeJwt(idToken);
  const audience = [claims?.aud ?? []].flat();
  if (!claims || claims.iss !== sso.issuer || !audience.includes(CLIENT_ID)) {
    throw new AuthError("The SSO server answered with a token that is not meant for this client.");
  }
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now()) {
    throw new AuthError("The SSO server answered with a token that is already expired. Check the clock of this computer.");
  }
  return { idToken, refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : null };
}

function assertTrusted(urls: string[], baseUrl: string): void {
  const [issuer, ...endpoints] = urls.map((url) => new URL(url));
  if (!isSafeForCredentials(issuer) || endpoints.some((endpoint) => endpoint.origin !== issuer.origin)) {
    throw new AuthError(`The SSO addresses of ${baseUrl} are not safe to use: ${urls.join(", ")}.`);
  }
}

function describeMissingSso(settings: ClusterSettings): string {
  const reason = settings.oidcConfig
    ? `This server signs in through an external provider (${settings.oidcConfig.name ?? "OIDC"}), which argocd-mcp does not support.`
    : "SSO is not set up on this server.";
  return `${reason} Add "token", or "username" and "password", to this instance in the instances file.`;
}

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}
