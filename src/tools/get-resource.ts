import { textResult } from "@/format.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { describeResource, findResource, readResourceQuery } from "@/resource-lookup.js";
import type { ToolArgs } from "@/tool-args.js";
import { requireApp } from "@/tool-context.js";

const LAST_APPLIED = "kubectl.kubernetes.io/last-applied-configuration";

export async function handleGetResource(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const app = requireApp(ctx);
  const query = readResourceQuery(args, args.requireString("name", "Use list_resources to find it."));
  const node = findResource(await ctx.client.getResourceTree(app, ctx.signal), query);
  const manifest = await ctx.client.getManifest(app, node, ctx.signal);
  return textResult([describeResource(node), JSON.stringify(withoutBookkeeping(manifest), null, 2)]);
}

/** Drops fields that repeat the manifest and say nothing about the resource. */
function withoutBookkeeping(manifest: Record<string, unknown>): Record<string, unknown> {
  const { managedFields: _managedFields, annotations, ...metadata } = (manifest.metadata ?? {}) as Record<string, unknown>;
  const { [LAST_APPLIED]: _lastApplied, ...kept } = (annotations ?? {}) as Record<string, unknown>;
  return { ...manifest, metadata: Object.keys(kept).length > 0 ? { ...metadata, annotations: kept } : metadata };
}
