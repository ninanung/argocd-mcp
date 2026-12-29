export type QueryValue = string | number | boolean;
export type Query = Record<string, QueryValue | QueryValue[] | undefined>;

export interface RequestOptions {
  method?: "GET" | "POST" | "DELETE";
  query?: Query;
  /** Sent as JSON. */
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** A request that changes something. It is written to the audit log as it is, so it must not hold secrets. */
export interface ChangeRequest {
  method: "POST" | "DELETE";
  path: string;
  query?: Query;
  body?: unknown;
}

export interface ResourceRef {
  group: string;
  version: string;
  kind: string;
  namespace: string;
  name: string;
}

export interface LogQuery {
  podName: string;
  namespace: string;
  container?: string;
  sinceSeconds?: number;
  tailLines?: number;
  filter?: string;
  previous?: boolean;
}

export interface LogLine {
  time: string;
  pod: string;
  text: string;
}

export interface PodLogs {
  /** The newest lines, oldest first. */
  lines: LogLine[];
  /** How many lines the server sent, including the ones that were not kept. */
  received: number;
  error: string | null;
}
