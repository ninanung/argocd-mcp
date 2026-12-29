import type { ToolResult } from "@/interfaces/tools.js";

export const MAX_OUTPUT_CHARS = 40_000;

const UNIT_SECONDS: Record<string, number> = { d: 86_400, h: 3_600, m: 60, s: 1 };

export function textResult(text: string | string[]): ToolResult {
  return { content: [{ type: "text", text: Array.isArray(text) ? text.join("\n") : text }] };
}

export function limitOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n[cut at ${MAX_OUTPUT_CHARS} of ${text.length} characters; narrow the request with filters or a smaller limit to see the rest]`;
}

/** `23h 59m`, `4m`, `12s` */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

/** Accepts `90`, `30m`, `1h30m`, `2d`; returns null for anything else. */
export function parseDuration(value: string | number): number | null {
  const text = String(value).trim();
  if (/^\d+$/.test(text)) return Number(text);
  if (!/^(\d+(\.\d+)?[dhms])+$/.test(text)) return null;
  let total = 0;
  for (const [, amount, unit] of text.matchAll(/(\d+(?:\.\d+)?)([dhms])/g)) {
    total += Number(amount) * UNIT_SECONDS[unit];
  }
  return Math.round(total);
}

/** `2026-12-27T01:05:00Z (1d 2h ago)` */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return "unknown time";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  const seconds = (Date.now() - at) / 1000;
  return seconds >= 0 ? `${iso} (${formatDuration(seconds)} ago)` : `${iso} (in ${formatDuration(-seconds)})`;
}

/** ` by dana`, or nothing when nobody is recorded. */
export function formatBy(who: string | null): string {
  return who ? ` by ${who}` : "";
}

/** For sorting: a missing or unreadable time counts as the oldest. */
export function toMillis(iso: string | null): number {
  return iso ? Date.parse(iso) || 0 : 0;
}

/** For the sources of one app, which often share a repository and with it the commit. */
export function shortRevisions(revisions: string[]): string {
  return [...new Set(revisions.map(shortRevision))].join(", ");
}

export function shortRevision(revision: string): string {
  return /^[0-9a-f]{40}$/.test(revision) ? revision.slice(0, 7) : revision;
}
