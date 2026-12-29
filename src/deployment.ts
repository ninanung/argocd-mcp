import { describeBlocked, describeFailures, describeHealth, describeOperation } from "@/app-outcome.js";
import { isSettled } from "@/app-state.js";
import type { AppState } from "@/app-state.js";
import type { Application } from "@/argocd-model.js";
import { ToolError } from "@/errors.js";
import { shortRevisions } from "@/format.js";
import type { ToolContext } from "@/interfaces/tools.js";
import type { ChangeReport } from "@/run-change.js";

/** What a sync and a rollback have in common: Argo CD runs both as an operation that applies a version. */
export async function assertCanDeploy(app: Application, ctx: ToolContext): Promise<void> {
  if (app.busy) {
    const running = app.operation ? ` (${describeOperation(app.operation)})` : "";
    throw new ToolError(`An operation of ${app.name} is running already${running}. Use wait_for_app to wait for it or terminate_sync to stop it.`);
  }
  await assertMaySync(app, ctx);
  const windows = await ctx.client.getSyncWindows(app.name, ctx.signal);
  if (!windows.canSync) {
    throw new ToolError(`A sync window of the project ${app.project} does not allow it now (${windows.active.join("; ") || "no window is open"}).`);
  }
}

export async function assertMaySync(app: Application, { client, signal }: ToolContext): Promise<void> {
  if (await client.canI("applications", "sync", `${app.project}/${app.name}`, signal)) return;
  throw new ToolError(`Your Argo CD account may not sync ${app.name}. self_test shows the account and its permissions.`);
}

export function describeDestination({ destination, destinationNamespace }: Application): string {
  return `destination: ${destination}, namespace ${destinationNamespace || "none"}`;
}

export function isDeploymentDone(state: AppState, previous: AppState | null): boolean {
  if (state.operation === "failed" || state.operation === "blocked") return true;
  return state.operation === "done" && isSettled(state, previous);
}

export async function reportDeployment(title: string, state: AppState, ctx: ToolContext): Promise<ChangeReport> {
  const { app, operation, health } = state;
  const last = app.operation;
  if (operation === "running" || !last) {
    const step = last?.message ? `: ${last.message}` : ".";
    return { lines: [`The ${title} is still running${step}`, "Use wait_for_app to go on waiting."], failed: false };
  }
  if (operation === "blocked") {
    return { lines: [`Argo CD accepted the ${title}, but it does not run yet. ${describeBlocked(last)}`], failed: true };
  }
  const healthLines = await describeHealth(state, ctx);
  if (operation === "failed") {
    return { lines: [`The ${title} failed: ${last.message}`, ...describeFailures(last), ...healthLines], failed: true };
  }
  const id = app.history.at(-1)?.id;
  const deployed = `The ${title} succeeded. Deployed: ${shortRevisions(last.revisions)}${id === undefined ? "" : ` (history id ${id})`}.`;
  return { lines: [deployed, ...healthLines], failed: ["degraded", "missing", "unknown"].includes(health) };
}
