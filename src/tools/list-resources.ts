import { textResult } from "@/format.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { describeMerged, mergeResources } from "@/resource-list.js";
import type { ToolArgs } from "@/tool-args.js";
import { requireApp } from "@/tool-context.js";

export async function handleListResources(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const name = requireApp(ctx);
  const limit = args.integer("limit", 200, 1000);
  const [kind, text] = [args.string("kind")?.toLowerCase(), args.string("name")?.toLowerCase()];
  const [sync, health] = [args.string("sync_status")?.toLowerCase(), args.string("health_status")?.toLowerCase()];
  const [app, nodes] = await Promise.all([
    ctx.client.getApplication(name, ctx.signal),
    ctx.client.getResourceTree(name, ctx.signal),
  ]);

  const all = mergeResources(app.resources, nodes);
  if (all.length === 0) return textResult(`${name} has no resources.`);
  const found = all.filter(
    ({ resource }) =>
      (!kind || resource.kind.toLowerCase() === kind) &&
      (!text || resource.name.toLowerCase().includes(text)) &&
      (!sync || resource.sync.toLowerCase() === sync) &&
      (!health || (resource.health?.status ?? "").toLowerCase() === health)
  );
  if (found.length === 0) {
    const kinds = [...new Set(all.map(({ resource }) => resource.kind))].sort().join(", ");
    return textResult(`None of the ${all.length} resources match. Kinds in this app: ${kinds}.`);
  }
  const lines = found.slice(0, limit).map(describeMerged);
  if (found.length > limit) lines.push(`… ${found.length - limit} more; raise limit or add filters.`);
  return textResult([`${found.length} of ${all.length} resources`, ...lines]);
}
