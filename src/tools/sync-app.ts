import { randomUUID } from "node:crypto";
import type { Application, DesiredResource } from "@/argocd-model.js";
import { syncRequest } from "@/change-requests.js";
import { describeRevisions } from "@/commit-lookup.js";
import { assertCanDeploy, describeDestination, isDeploymentDone, reportDeployment } from "@/deployment.js";
import { ToolError } from "@/errors.js";
import { formatTime, shortRevisions } from "@/format.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { compareResources, describeChanges, describeImageChanges } from "@/resource-diff.js";
import type { ResourceChange } from "@/resource-diff.js";
import { describeResource } from "@/resource-lookup.js";
import { forecastRollouts } from "@/rollout-forecast.js";
import { runChange } from "@/run-change.js";
import type { ChangePlan } from "@/run-change.js";
import type { ToolArgs } from "@/tool-args.js";

/** SyncFail hooks run only after a failure, so they alone are no reason for a sync. */
const HOOKS_OF_EACH_SYNC = ["PreSync", "Sync", "PostSync"];
const NO_COMPARISON = ["ComparisonError", "InvalidSpecError", "UnknownError"];
const WORDING = { create: "does not exist yet; it is created", leftover: "no longer in Git; it is deleted" };

export async function handleSyncApp(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const prune = args.boolean("prune");
  return runChange(args, ctx, (app, confirming) => planSync(app, confirming, prune, ctx));
}

async function planSync(seen: Application, confirming: boolean, prune: boolean, ctx: ToolContext): Promise<ChangePlan | string> {
  const { client, signal } = ctx;
  await assertCanDeploy(seen, ctx);
  // The first call looks for new commits. The second one deploys the commit that Argo CD has compared by now. With
  // auto-sync, looking for new commits could already deploy them.
  const app = confirming || seen.autoSync ? seen : await client.refreshApplication(seen.name, signal);
  assertCompared(app);
  const { name, autoSync, sources, history } = app;
  const { revisions } = app.sync;
  const latest = history.at(-1);
  // Read after the app: a newer comparison in between then changes the code, but never the commit without the code.
  const [managed, desired, deployed, target] = await Promise.all([
    client.getManagedResources(name, signal),
    client.getDesiredResources(name, revisions, signal),
    latest ? describeRevisions(client, name, { ...latest, historyId: latest.id }, signal) : ["nothing yet"],
    describeRevisions(client, name, { revisions, sources }, signal),
  ]);
  const changes = compareResources(managed, WORDING);
  const applied = changes.filter((change) => change.type !== "leftover" || prune);
  const leftovers = changes.filter((change) => !applied.includes(change));
  const hooks = desired.filter(({ hookTypes }) => hookTypes.some((type) => HOOKS_OF_EACH_SYNC.includes(type)));
  if (applied.length === 0 && hooks.length === 0) {
    const place = `${name} matches Git at ${shortRevisions(revisions)}, so a sync would change nothing.`;
    return [place, ...describeLeftovers(leftovers)].join("\n");
  }

  const forecasts = await forecastRollouts(name, applied, ctx);
  const title = `sync of ${name}`;
  const marker = randomUUID();
  return {
    title,
    preview: [
      describeDestination(app),
      ...deployed.map((text) => `deployed now: ${text}`),
      ...target.map((text) => `to deploy: ${text}`),
      ...describeImageChanges(applied),
      ...forecasts.map(({ text }) => text),
      ...hooks.map(describeHook),
      ...describeLeftovers(leftovers),
      ...describeSettings(app),
      ...(applied.length > 0
        ? [`${applied.length} ${applied.length === 1 ? "resource changes" : "resources change"} (now → after the sync):`, ...describeChanges(applied)]
        : ["No resource differs from Git, so the sync would only run the hooks again."]),
    ],
    basis: {
      app: app.uid,
      autoSync: autoSync !== null,
      prune,
      lastDeployment: latest?.id ?? null,
      changes: applied.map(({ resource, type, fields }) => [resource, type, fields]),
      hooks: hooks.map((hook) => hook.manifest),
      rollouts: forecasts.map(({ course }) => course),
    },
    request: syncRequest(name, { revisions: autoSync ? [] : revisions, prune, marker }),
    isVisible: (state) => state.app.operation?.marker === marker,
    isDone: isDeploymentDone,
    report: async (state) => {
      const report = await reportDeployment(title, state, ctx);
      const got = state.app.operation?.revisions ?? [];
      if (state.operation !== "done" || got.join() === revisions.join()) return report;
      const note = `This is not the commit of the preview (${shortRevisions(revisions)}): auto-sync apps get the newest one.`;
      return { ...report, lines: [...report.lines, note] };
    },
  };
}

function assertCompared({ name, sync, conditions }: Application): void {
  const errors = conditions.filter(({ type }) => NO_COMPARISON.includes(type));
  if (errors.length === 0 && sync.status !== "Unknown" && sync.revisions.length > 0) return;
  const reasons = errors.map(({ type, message }) => `${type}: ${message}`).join("\n") || `its sync status is ${sync.status}.`;
  throw new ToolError(`Argo CD could not compare ${name} with Git, so nobody can tell what a sync would do. ${reasons}`);
}

function describeHook({ hookTypes, ...resource }: DesiredResource): string {
  return `runs as ${hookTypes.join(" and ")} hook: ${describeResource(resource)}`;
}

function describeLeftovers(leftovers: ResourceChange[]): string[] {
  if (leftovers.length === 0) return [];
  const names = leftovers.map(({ resource }) => describeResource(resource)).join(", ");
  return [`no longer in Git, but kept unless prune is true: ${names}`];
}

function describeSettings({ autoSync, comparedAt, syncOptions }: Application): string[] {
  return [
    `Argo CD compared the app with Git ${formatTime(comparedAt)}.`,
    ...(syncOptions.length > 0 ? [`sync options of the app: ${syncOptions.join(", ")}`] : []),
    ...(autoSync ? ["Auto-sync is on. Argo CD then accepts no fixed commit: it deploys the one that is the newest when the sync starts."] : []),
  ];
}
