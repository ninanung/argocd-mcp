import { describeRevisions } from "@/commit-lookup.js";
import { formatTime, textResult } from "@/format.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { compareResources } from "@/resource-diff.js";
import type { ToolArgs } from "@/tool-args.js";
import { requireApp } from "@/tool-context.js";

const WORDING = {
  create: "does not exist yet; a sync creates it",
  leftover: "no longer in Git; only a sync with prune deletes it",
};

export async function handleGetAppDiff(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const name = requireApp(ctx);
  const [kind, resourceName] = [args.string("kind")?.toLowerCase(), args.string("name")];
  const [app, resources] = await Promise.all([
    ctx.client.getApplication(name, ctx.signal),
    ctx.client.getManagedResources(name, ctx.signal),
  ]);
  const selected = resources.filter(
    (r) => (!kind || r.kind.toLowerCase() === kind) && (!resourceName || r.name === resourceName)
  );
  const changes = compareResources(selected, WORDING);
  const targets = await describeRevisions(ctx.client, name, { revisions: app.sync.revisions, sources: app.sources }, ctx.signal);
  return textResult([
    `${changes.length} of ${selected.length} resources differ from Git. Argo CD compared them ${formatTime(app.comparedAt)}.`,
    ...targets.map((target) => `compared with: ${target}`),
    ...changes.map((change) => change.text),
  ]);
}
