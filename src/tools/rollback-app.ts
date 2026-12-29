import { describeOperation } from "@/app-outcome.js";
import type { Application, DesiredResource, HistoryEntry, ManagedResource } from "@/argocd-model.js";
import { rollbackRequest } from "@/change-requests.js";
import { describeRevisions } from "@/commit-lookup.js";
import type { DeployedVersion } from "@/commit-lookup.js";
import { assertCanDeploy, describeDestination, isDeploymentDone, reportDeployment } from "@/deployment.js";
import { ToolError } from "@/errors.js";
import { formatBy, formatTime, shortRevisions } from "@/format.js";
import type { ReplacedVersion } from "@/interfaces/rollback-app.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { compareResources, describeChanges, describeImageChanges } from "@/resource-diff.js";
import type { ResourceChange } from "@/resource-diff.js";
import { describeResource } from "@/resource-lookup.js";
import { forecastRollouts } from "@/rollout-forecast.js";
import { runChange } from "@/run-change.js";
import type { ChangePlan } from "@/run-change.js";
import type { ToolArgs } from "@/tool-args.js";

const MAX_LISTED = 10;
const MIXED_VERSIONS =
  "The cluster may hold parts of more than one version. The rollback applies every resource of the older version again and deletes nothing.";
const WORDING = {
  create: "is not part of the version that runs now; it is created",
  leftover: "is not part of the older version; it stays in the cluster",
};

export async function handleRollbackApp(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  return runChange(args, ctx, (app) => planRollback(app, args.string("id"), ctx));
}

async function planRollback(app: Application, id: string | undefined, ctx: ToolContext): Promise<ChangePlan | string> {
  const { client, signal } = ctx;
  const { name } = app;
  if (app.autoSync) {
    throw new ToolError(
      `Argo CD refuses a rollback of ${name} because auto-sync is on. Revert the commit in Git instead: Argo CD then deploys the revert by itself.`
    );
  }
  const target = findDeployment(app, id);
  await assertCanDeploy(app, ctx);
  const { operation } = app;
  // After anything else the cluster can hold more than one version.
  const isUniform = operation === null || (operation.phase === "Succeeded" && !operation.dryRun && !operation.partial);
  const current = findReplaced(app, target);
  const [before, after, from, to] = await Promise.all([
    readVersion(app, current, ctx),
    readVersion(app, target, ctx),
    describeRevisions(client, name, current, signal),
    describeRevisions(client, name, { ...target, historyId: target.id }, signal),
  ]);
  const changes = before && after ? compareResources(pair(before, after), WORDING) : null;
  const sameSettings = changes !== null && target.sources.every((source, i) => source.settings === app.sources[i]?.settings);
  if (isUniform && sameSettings && changes.length === 0) {
    return `${name} already runs what history id ${target.id} describes (${shortRevisions(target.revisions)}), so a rollback would change nothing.`;
  }

  const forecasts = await forecastRollouts(name, changes ?? [], ctx);
  const title = `rollback of ${name} to history id ${target.id}`;
  const startedBefore = operation?.startedAt ?? null;
  return {
    title,
    preview: [
      describeDestination(app),
      ...from.map((text) => `${current.label}: ${text}`),
      ...(operation && !isUniform ? [`last operation: ${describeOperation(operation)}`, MIXED_VERSIONS] : []),
      ...to.map((text) => `goes back to: ${text}`),
      `that version was deployed ${formatTime(target.deployedAt)}${formatBy(target.initiatedBy)}`,
      ...describeImageChanges(changes ?? []),
      ...forecasts.map(({ text }) => text),
      ...describeEffects(app, after ?? []),
      ...(sameSettings
        ? []
        : ["The settings of the source, such as its path or Helm values, were different then. Argo CD restores them too, but this preview cannot show what that changes."]),
      ...(changes ? describeDifferences(changes) : []),
    ],
    basis: {
      app: app.uid,
      target: [target.id, target.deployedAt, target.revisions],
      current: [current.revisions, app.history.at(-1)?.id ?? null, startedBefore],
      changes: changes?.map(({ resource, type, fields }) => [resource, type, fields]) ?? null,
      rollouts: forecasts.map(({ course }) => course),
    },
    request: rollbackRequest(name, target.id),
    isVisible: ({ app: { operation: seen, busy } }) =>
      seen !== null && seen.marker === null && isSameVersion(seen, target) && (busy || seen.startedAt !== startedBefore),
    isDone: isDeploymentDone,
    report: (state) => reportDeployment(title, state, ctx),
  };
}

function findDeployment({ name, history }: Application, id: string | undefined): HistoryEntry {
  if (history.length === 0) throw new ToolError(`Argo CD has recorded no deployment of ${name}, so there is nothing to go back to.`);
  const found = id !== undefined && /^\d+$/.test(id) ? history.find((entry) => entry.id === Number(id)) : undefined;
  if (found) return found;
  const recent = history.slice(-MAX_LISTED).reverse();
  const lines = recent.map((e) => `- id ${e.id}: ${shortRevisions(e.revisions)}, ${formatTime(e.deployedAt)}${formatBy(e.initiatedBy)}`);
  const problem = id === undefined ? '"id" is required.' : `${name} has no deployment with the history id "${id}".`;
  throw new ToolError([`${problem} Recent deployments, newest first (get_app_history shows their commits):`, ...lines].join("\n"));
}

/** A sync that failed can have changed a part of the cluster, so the rollback replaces what it tried to deploy. */
function findReplaced({ operation, history, sources }: Application, target: HistoryEntry): ReplacedVersion {
  const hasFailed = operation !== null && operation.phase !== "Succeeded" && !operation.dryRun && !operation.partial;
  if (hasFailed && operation.revisions.length > 0 && !isSameVersion(operation, target)) {
    return { label: "tried last", revisions: operation.revisions, sources };
  }
  const latest = history.at(-1) ?? target;
  return { label: "runs now", revisions: latest.revisions, sources: latest.sources, historyId: latest.id };
}

function isSameVersion(a: { revisions: string[] }, b: { revisions: string[] }): boolean {
  return a.revisions.join() === b.revisions.join();
}

/** Null when the app had another number of sources then: Argo CD can only render past commits of today's sources. */
async function readVersion(app: Application, { revisions }: DeployedVersion, ctx: ToolContext): Promise<DesiredResource[] | null> {
  if (revisions.length !== app.sources.length) return null;
  return ctx.client.getDesiredResources(app.name, revisions, ctx.signal);
}

function pair(before: DesiredResource[], after: DesiredResource[]): ManagedResource[] {
  const pairs = new Map<string, ManagedResource>();
  const add = (resources: DesiredResource[], side: "live" | "desired"): void => {
    for (const { group, kind, namespace, name, manifest, hookTypes } of resources) {
      if (hookTypes.length > 0) continue;
      const key = [group, kind, namespace, name].join("/");
      const found = pairs.get(key) ?? { group, kind, namespace, name, live: null, desired: null };
      pairs.set(key, { ...found, [side]: manifest });
    }
  };
  add(before, "live");
  add(after, "desired");
  return [...pairs.values()];
}

function describeDifferences(changes: ResourceChange[]): string[] {
  if (changes.length === 0) return ["No resource differs between the two versions."];
  const count = changes.length === 1 ? "1 resource differs" : `${changes.length} resources differ`;
  return [`${count} between the two versions (now → older version):`, ...describeChanges(changes)];
}

function describeEffects(app: Application, after: DesiredResource[]): string[] {
  const hooks = after.filter((resource) => resource.hookTypes.length > 0);
  const lines = [`Git stays as it is, so the next sync deploys the newest commit again. ${app.name} is OutOfSync as long as that commit describes something else.`];
  if (hooks.length > 0) lines.push(`A rollback runs no hooks, so these do not run: ${hooks.map(describeResource).join(", ")}.`);
  if (after.some((resource) => resource.kind === "Secret")) lines.push("Argo CD hides the values of Secrets, so changes in them are not shown.");
  return lines;
}
