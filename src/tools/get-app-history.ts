import type { HistoryEntry } from "@/argocd-model.js";
import { mapLimit } from "@/async.js";
import { describeRevisions } from "@/commit-lookup.js";
import { formatBy, formatTime, textResult } from "@/format.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import type { ToolArgs } from "@/tool-args.js";
import { requireApp } from "@/tool-context.js";

const PARALLEL_LOOKUPS = 5;

export async function handleGetAppHistory(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const name = requireApp(ctx);
  const limit = args.integer("limit", 10, 100);
  const { history } = await ctx.client.getApplication(name, ctx.signal);
  if (history.length === 0) return textResult(`Argo CD has recorded no deployment of ${name}.`);

  const newestFirst = [...history].reverse().slice(0, limit);
  const entries = await mapLimit(newestFirst, PARALLEL_LOOKUPS, (entry) => describeEntry(entry, name, ctx));
  const current = `${entries[0]}\n    this is the current deployment`;
  const lines = [`${newestFirst.length} of ${history.length} deployments, newest first`, current, ...entries.slice(1)];
  if (newestFirst.some((entry) => !entry.initiatedBy)) lines.push("Where nobody is named, Argo CD did not record who started the deployment.");
  return textResult(lines);
}

async function describeEntry(entry: HistoryEntry, app: string, { client, signal }: ToolContext): Promise<string> {
  const revisions = await describeRevisions(client, app, { ...entry, historyId: entry.id }, signal);
  return [`- id ${entry.id}: ${formatTime(entry.deployedAt)}${formatBy(entry.initiatedBy)}`, ...revisions.map((r) => `    ${r}`)].join("\n");
}
