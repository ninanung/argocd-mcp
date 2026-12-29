import { sleep } from "@/async.js";
import { ApiError, ConnectionError } from "@/errors.js";
import type { PollOptions, PollResult } from "@/interfaces/poll.js";
export type { PollOptions, PollResult } from "@/interfaces/poll.js";

const MAX_FAILURES = 3;
/** The last reading may end this much after the time is up. */
const LAST_READING_MS = 5_000;

/** Reads a state again and again until it is the wanted one. Only throws when the signal aborts. */
export async function poll<T>({ read, isDone, intervalMs, timeoutMs, signal }: PollOptions<T>): Promise<PollResult<T>> {
  const deadline = Date.now() + timeoutMs;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs + LAST_READING_MS)]);
  let state: T | null = null;
  let error: Error | null = null;
  let failures = 0;
  while (true) {
    try {
      const next = await read(limit);
      const done = isDone(next, state);
      [state, error, failures] = [next, null, 0];
      if (done) return { state, done, error };
    } catch (err) {
      signal.throwIfAborted();
      if (!(err instanceof Error)) throw err;
      [error, failures] = [err, failures + 1];
      if (!isTemporary(err) || failures >= MAX_FAILURES) return { state, done: false, error };
    }
    if (Date.now() + intervalMs > deadline) return { state, done: false, error };
    await sleep(intervalMs, undefined, { signal });
  }
}

function isTemporary(err: Error): boolean {
  return err instanceof ConnectionError || (err instanceof ApiError && err.status >= 500);
}
