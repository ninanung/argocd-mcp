import { getRouteHosts } from "@/app-hosts.js";
import { describeOperation } from "@/app-outcome.js";
import type { Application, AppSource } from "@/argocd-model.js";
import { formatBy, formatTime, shortRevisions, textResult } from "@/format.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { describeResource } from "@/resource-lookup.js";
import type { ToolArgs } from "@/tool-args.js";
import { requireApp } from "@/tool-context.js";

const MAX_OUT_OF_SYNC = 20;

export async function handleGetApp(_args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const app = await ctx.client.getApplication(requireApp(ctx), ctx.signal);
  const routeHosts = await getRouteHosts(ctx.client, app, ctx.signal);
  const rollouts = app.resources.filter((r) => r.kind === "Rollout").map((r) => r.name);
  const lines = [
    `${app.name}: health ${app.health.status}${app.health.message ? ` (${app.health.message})` : ""}, sync ${app.sync.status}`,
    `project: ${app.project}`,
    ...app.sources.map((source) => `source: ${describeSource(source)}`),
    `destination: ${app.destination}, namespace ${app.destinationNamespace || "none"}`,
    `deployed: ${describeDeployed(app)}`,
    `compared with: ${shortRevisions(app.sync.revisions) || "nothing yet"}, ${formatTime(app.comparedAt)}`,
    `auto-sync: ${describeAutoSync(app)}`,
    `last operation: ${app.operation ? describeOperation(app.operation) : "none"}`,
    `images: ${app.images.join(", ") || "none"}`,
    `addresses: ${describeAddresses(app, routeHosts)}`,
    ...describeOutOfSync(app),
    ...app.conditions.map((condition) => `condition: ${condition.type}: ${condition.message}`),
  ];
  if (rollouts.length > 0) lines.push(`rollouts: ${rollouts.join(", ")}; use get_rollout to see whether a promotion is waiting`);
  lines.push(`web: ${ctx.client.webUrl(app)}`);
  return textResult(lines);
}

function describeSource(source: AppSource): string {
  const place = source.chart ? `chart ${source.chart}` : `path ${source.path || "."}`;
  return `${source.repoUrl}, ${place}, target ${source.targetRevision}`;
}

function describeDeployed(app: Application): string {
  const latest = app.history.at(-1);
  if (!latest) return "no deployment recorded by Argo CD";
  return `${shortRevisions(latest.revisions)}, ${formatTime(latest.deployedAt)}${formatBy(latest.initiatedBy)} (history id ${latest.id})`;
}

function describeAddresses(app: Application, routeHosts: string[] | null): string {
  const known = [...app.urls, ...(routeHosts ?? [])].join(", ");
  if (!routeHosts) return `${known ? `${known}; ` : ""}the hosts of its Istio routes could not be read`;
  return known || "none known to Argo CD";
}

function describeAutoSync({ autoSync }: Application): string {
  if (!autoSync) return "off; changes in Git are deployed only when someone syncs";
  return `on (prune ${autoSync.prune ? "on" : "off"}, self-heal ${autoSync.selfHeal ? "on" : "off"})`;
}

function describeOutOfSync(app: Application): string[] {
  const changed = app.resources.filter((r) => r.sync === "OutOfSync");
  if (changed.length === 0) return [];
  const names = changed.slice(0, MAX_OUT_OF_SYNC).map(describeResource).join(", ");
  const more = changed.length > MAX_OUT_OF_SYNC ? ` and ${changed.length - MAX_OUT_OF_SYNC} more` : "";
  return [`out of sync: ${names}${more}; use get_app_diff for the fields`];
}
