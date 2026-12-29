export interface LoginTiming {
  /** How long the sign-in page can still be used. */
  pageValidMs: number;
  /** How long one tool call waits for it. */
  toolWaitMs: number;
}

export interface UnfinishedLogin {
  reason: string;
  /** Token that was saved at that time; a different one means that someone signed in since. */
  session: string | null;
}
