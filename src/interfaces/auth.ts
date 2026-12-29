export type AuthKind = "token" | "password" | "sso";

export interface AuthRequest {
  signal?: AbortSignal;
}

export interface AuthProvider {
  readonly kind: AuthKind;
  getToken(request?: AuthRequest): Promise<string>;
  /** Replaces a token the server refused, or explains why it cannot. */
  renew(rejectedToken: string, request?: AuthRequest): Promise<string>;
  /** How this instance signs in, as whom and for how long. Makes no request. */
  describe(): string;
}
