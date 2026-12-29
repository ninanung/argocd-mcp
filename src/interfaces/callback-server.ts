export interface LoginCallback {
  params: URLSearchParams;
  /** Shows the outcome in the browser tab that finished the sign-in. */
  respond: (ok: boolean, message: string) => Promise<void>;
}
