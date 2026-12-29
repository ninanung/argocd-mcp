import type { ChangeRequest } from "@/interfaces/argocd-client.js";

export interface AuditEntry {
  tool: string;
  instance?: string;
  args: Record<string, unknown>;
  durationMs: number;
  /** `sent`: a change is on its way. An entry with its result follows when the call ends. */
  status: "ok" | "error" | "sent";
  error?: string;
  request?: ChangeRequest;
}
