import { describeBlocked, describeHealth, describeOperation } from "@/app-outcome.js";
import { judgeOperation } from "@/app-state.js";
import type { AppState } from "@/app-state.js";
import type { Application } from "@/argocd-model.js";
import { terminateRequest } from "@/change-requests.js";
import { assertMaySync } from "@/deployment.js";
import { shortRevisions } from "@/format.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { runChange } from "@/run-change.js";
import type { ChangePlan, ChangeReport } from "@/run-change.js";
import type { ToolArgs } from "@/tool-args.js";

export async function handleTerminateSync(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  return runChange(args, ctx, (app) => planTermination(app, ctx));
}

async function planTermination(app: Application, ctx: ToolContext): Promise<ChangePlan | string> {
  const { name, operation, busy } = app;
  if (!busy || !operation) return `No sync or rollback of ${name} is running, so there is nothing to stop.`;
  const blocked = judgeOperation(app) === "blocked";
  const stopping = { ...operation, phase: "Terminating" };
  if (operation.phase === stopping.phase) return `The operation of ${name} is being stopped already.${blocked ? ` ${describeBlocked(stopping)}` : ""}`;
  await assertMaySync(app, ctx);
  const isSame = (now: Application): boolean => now.operation?.startedAt === operation.startedAt;
  return {
    title: `termination of the running operation of ${name}`,
    preview: [
      `running operation: ${describeOperation(operation)}`,
      `it deploys: ${shortRevisions(operation.revisions) || "unknown"}`,
      "What it applied so far stays in the cluster. Hooks that still run are deleted.",
      ...(blocked ? [describeBlocked(stopping)] : []),
    ],
    basis: [app.uid, operation.startedAt, operation.marker, operation.revisions],
    request: terminateRequest(name),
    isVisible: ({ app: now }) => !now.busy || now.operation?.phase === "Terminating" || !isSame(now),
    isDone: (state) => state.operation !== "running",
    report: (state) => reportTermination(state, isSame(state.app), ctx),
  };
}

async function reportTermination(state: AppState, isSame: boolean, ctx: ToolContext): Promise<ChangeReport> {
  const { app, operation } = state;
  const last = app.operation ? describeOperation(app.operation) : "unknown";
  if (!isSame) return { lines: [`The operation ended, and another one started since: ${last}`], failed: false };
  if (operation === "blocked" && app.operation) return { lines: [`Argo CD accepted the termination. ${describeBlocked(app.operation)}`], failed: false };
  if (operation === "running") return { lines: [`Argo CD is still stopping the operation: ${last}`, "Use wait_for_app to go on waiting."], failed: false };
  const headline = operation === "done" ? `The operation finished before it could be stopped: ${last}` : `The operation was stopped: ${last}`;
  return { lines: [headline, ...(await describeHealth(state, ctx))], failed: false };
}
