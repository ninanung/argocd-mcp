import { errorMessage, RequestTimeoutError } from "@/errors.js";
import { describeFailure } from "@/http.js";
import type { LogLine, PodLogs } from "@/interfaces/argocd-client.js";
import type { RawLogLine } from "@/interfaces/argocd-raw.js";

/** Reads one pod's log reply and keeps the newest `keep` lines. */
export async function readPodLogs(response: Response, url: string, keep: number, signal?: AbortSignal): Promise<PodLogs> {
  const lines: LogLine[] = [];
  let received = 0;
  let answered = false;
  let finished = false;
  let error: string | null = null;

  try {
    for await (const text of readLines(response)) {
      const { result, error: failure } = JSON.parse(text) as RawLogLine;
      answered = true;
      if (failure) error = failure.message ?? "the server stopped sending the log";
      if (!result) continue;
      if (result.last) {
        finished = true;
        continue;
      }
      // Argo CD reports a pod whose log cannot be read as a log line without a pod name.
      if (!result.podName) {
        error = result.content ?? "the log could not be read";
        continue;
      }
      received++;
      lines.push({ time: result.timeStampStr ?? "", pod: result.podName, text: result.content ?? "" });
      if (lines.length > keep) lines.shift();
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    error ??= err instanceof SyntaxError ? "the server sent an unreadable log line" : describeLogFailure(describeFailure(url, err));
  }
  // Argo CD ends every log with a marker, except when it no longer finds the pod.
  if (!answered) error ??= "the pod no longer exists; it was probably just replaced";
  if (!finished) error ??= "the server closed the log early, so newer lines may be missing";
  return { lines, received, error };
}

export function describeLogFailure(err: unknown): string {
  if (err instanceof RequestTimeoutError) return "reading took too long, so the newest lines are missing; use a shorter since";
  return errorMessage(err);
}

async function* readLines(response: Response): AsyncGenerator<string> {
  if (!response.body) return;
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    const parts = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = parts.pop() ?? "";
    for (const part of parts) if (part.trim()) yield part;
  }
  if (rest.trim()) yield rest;
}
