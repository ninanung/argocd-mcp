export interface SsoConfig {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  scope: string;
}

export interface LoginRequest {
  url: string;
  state: string;
  nonce: string;
  verifier: string;
}

export interface TokenSet {
  idToken: string;
  refreshToken: string | null;
}

export interface ClusterSettings {
  url?: string;
  dexConfig?: { connectors?: unknown[] | null } | null;
  oidcConfig?: { name?: string } | null;
}

export interface DiscoveryDocument {
  issuer?: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  scopes_supported?: string[];
}

export interface TokenResponse {
  id_token?: unknown;
  refresh_token?: unknown;
}
