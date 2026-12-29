import type { ResourceNode } from "@/argocd-model.js";
import { errorMessage, ToolError } from "@/errors.js";
import { textResult } from "@/format.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { findResource } from "@/resource-lookup.js";
import { describeRolloutView, readRolloutView } from "@/rollout-view.js";
import type { ToolArgs } from "@/tool-args.js";
import { requireApp } from "@/tool-context.js";

const MAX_ROLLOUTS = 5;

export async function handleGetRollout(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const app = requireApp(ctx);
  const name = args.string("name");
  const nodes = await ctx.client.getResourceTree(app, ctx.signal);
  const rollouts = nodes.filter((node) => node.kind === "Rollout");
  if (rollouts.length === 0) {
    return textResult(`${app} has no Rollout, so nothing has to be promoted: a sync alone puts the new version into service.`);
  }
  const selected = name ? [findResource(rollouts, { name })] : rollouts;
  if (selected.length > MAX_ROLLOUTS) {
    throw new ToolError(`${app} has ${selected.length} Rollouts. Pass "name": ${selected.map((r) => r.name).join(", ")}.`);
  }
  const texts = await Promise.all(selected.map((rollout) => describeRollout(rollout, nodes, app, ctx)));
  return textResult(texts.join("\n\n"));
}

async function describeRollout(rollout: ResourceNode, nodes: ResourceNode[], app: string, ctx: ToolContext): Promise<string> {
  const [view, actions] = await Promise.all([readRolloutView(rollout, nodes, app, ctx), describeActions(rollout, app, ctx)]);
  return [...describeRolloutView(view), `actions Argo CD offers now: ${actions}`].join("\n");
}

async function describeActions(rollout: ResourceNode, app: string, { client, signal }: ToolContext): Promise<string> {
  try {
    const actions = await client.getActions(app, rollout, signal);
    return actions.filter((action) => !action.disabled).map((action) => action.name).join(", ") || "none";
  } catch (err) {
    if (signal.aborted) throw err;
    return `unknown (${errorMessage(err)})`;
  }
}
