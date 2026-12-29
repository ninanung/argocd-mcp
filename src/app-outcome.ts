import { judgeRollout } from "@/app-state.js";
import type { AppState, HealthVerdict } from "@/app-state.js";
import type { OperationState } from "@/argocd-model.js";
import { formatBy, formatTime } from "@/format.js";
import type { ToolContext } from "@/interfaces/tools.js";
import { describeMerged, mergeResources } from "@/resource-list.js";
import { describeResource } from "@/resource-lookup.js";
import { describePromotion } from "@/rollout.js";

const MAX_LISTED = 10;
/** The most urgent first. */
const NOT_HEALTHY = ["Degraded", "Missing", "Unknown", "Suspended", "Progressing"];
const HEALTH_TEXTS: Record<HealthVerdict, string> = {
  healthy: "is healthy.",
  progressing: "is still rolling out. Use wait_for_app to go on waiting.",
  waiting: "waits for a promotion. get_rollout compares the versions; promote_rollout goes on, if changes are allowed here.",
  degraded: "is Degraded.",
  suspended: "is Suspended: something in it is paused.",
  missing: "lacks resources that should exist.",
  unknown: "has no known health, so Argo CD cannot tell whether it works.",
};

export function describeOperation({ phase, startedAt, finishedAt, initiatedBy, dryRun, partial, message }: OperationState): string {
  // Between two attempts Argo CD keeps the phase Running although the last attempt has ended.
  const ended = finishedAt && phase !== "Running";
  const time = ended ? `finished ${formatTime(finishedAt)}` : startedAt ? `started ${formatTime(startedAt)}` : "not started yet";
  const scope = `${partial ? " (only selected resources)" : ""}${dryRun ? " (dry run)" : ""}`;
  return `${phase}${scope}, ${time}${formatBy(initiatedBy)}${message ? `: ${message}` : ""}`;
}

/** For an operation that Argo CD has accepted, but that a sync window keeps from running. */
export function describeBlocked({ phase }: OperationState): string {
  return phase === "Terminating"
    ? "A sync window blocks the operation. Argo CD ends it only after the window allows a sync again, and starts no other one before."
    : "A sync window blocks the operation. It runs once the window allows it. terminate_sync stops it, but that also takes effect only then.";
}

/** What went wrong in a sync, one line per resource or hook. */
export function describeFailures({ results }: OperationState): string[] {
  const failed = results.filter((r) => r.status === "SyncFailed" || ["Failed", "Error"].includes(r.hookPhase));
  const lines = failed
    .slice(0, MAX_LISTED)
    .map((r) => `- ${describeResource(r)}${r.hookType ? ` (${r.hookType} hook)` : ""} failed${r.message ? `: ${r.message}` : ""}`);
  return failed.length > MAX_LISTED ? [...lines, `… ${failed.length - MAX_LISTED} more failed`] : lines;
}

/** How the app is doing, with the resources that keep it from being healthy. */
export async function describeHealth(
  { app, rollouts, operation, health }: AppState,
  { client, signal }: Pick<ToolContext, "client" | "signal">
): Promise<string[]> {
  const hasRollout = app.resources.some(({ kind }) => kind === "Rollout");
  const waiting = rollouts.filter(({ state }) => judgeRollout(state) === "waiting");
  const lines = [
    `${app.name} ${HEALTH_TEXTS[health]}`,
    ...(health === "healthy" && hasRollout ? ["All users get the newest version of its Rollouts."] : []),
    ...waiting.map(({ resource, state }) => `${describeResource(resource)}: promotion ${describePromotion(state)}`),
  ];
  const isFine = health === "healthy" || (health === "waiting" && app.health.status !== "Degraded");
  // The pods of a failed hook do not count for the health of the app.
  if (isFine && operation !== "failed") return lines;

  const rank = (status: string | undefined): number => NOT_HEALTHY.indexOf(status ?? "");
  const notHealthy = mergeResources(app.resources, await client.getResourceTree(app.name, signal))
    .filter(({ resource }) => rank(resource.health?.status) >= 0)
    .sort((a, b) => rank(a.resource.health?.status) - rank(b.resource.health?.status));
  lines.push(...notHealthy.slice(0, MAX_LISTED).map(describeMerged));
  if (notHealthy.length > MAX_LISTED) lines.push(`… ${notHealthy.length - MAX_LISTED} more; use list_resources`);
  if (notHealthy.some(({ resource }) => resource.kind === "Pod" && resource.health?.status === "Degraded")) {
    lines.push("get_logs and get_events with the name of a pod tell more.");
  }
  return lines;
}
