export interface PollOptions<T> {
  read: (signal: AbortSignal) => Promise<T>;
  /** `previous` is what the reading before showed; null at the first one. */
  isDone: (state: T, previous: T | null) => boolean;
  intervalMs: number;
  timeoutMs: number;
  signal: AbortSignal;
}

export interface PollResult<T> {
  /** The last state that could be read. */
  state: T | null;
  done: boolean;
  /** Why the last reading failed; null when it worked. */
  error: Error | null;
}
