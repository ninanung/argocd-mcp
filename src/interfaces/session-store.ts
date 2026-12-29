export interface StoredSession {
  url: string;
  issuer: string;
  idToken: string;
  /** Null when the server did not issue one, or refused the last one. */
  refreshToken: string | null;
}

export interface LockInfo {
  owner: string;
  pid: number;
}
