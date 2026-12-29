import { formatTime, textResult, toMillis } from "@/format.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { describeResource, findResource, readResourceQuery } from "@/resource-lookup.js";
import type { ToolArgs } from "@/tool-args.js";
import { requireApp } from "@/tool-context.js";

export async function handleGetEvents(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const app = requireApp(ctx);
  const limit = args.integer("limit", 50, 500);
  const name = args.string("name") ?? (args.string("kind") ? args.requireString("name", "It goes together with kind.") : undefined);
  const node = name ? findResource(await ctx.client.getResourceTree(app, ctx.signal), readResourceQuery(args, name)) : null;
  const events = await ctx.client.getEvents(app, node, ctx.signal);

  const subject = node ? describeResource(node) : `the Application ${app} itself`;
  if (events.length === 0) return textResult(`No recent events for ${subject}. Kubernetes keeps events for about an hour by default.`);
  const newestFirst = events.sort((a, b) => toMillis(b.lastSeen) - toMillis(a.lastSeen)).slice(0, limit);
  return textResult([
    `${newestFirst.length} of ${events.length} events for ${subject}, newest first`,
    ...newestFirst.map((e) => `- ${formatTime(e.lastSeen)} ${e.type} ${e.reason}${e.count > 1 ? ` x${e.count}` : ""}: ${e.message}`),
  ]);
}
