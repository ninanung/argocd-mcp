import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { describeResource } from "@/resource-lookup.js";
import { openRollout, planRolloutChange } from "@/rollout-change.js";
import { runChange } from "@/run-change.js";
import type { ToolArgs } from "@/tool-args.js";

export async function handleAbortRollout(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  return runChange(args, ctx, async (app) => {
    const view = await openRollout(app, args.string("name"), ctx);
    const { rollout, state } = view;
    const title = describeResource(rollout);
    if (state.aborted) return `The update of ${title} was aborted already.`;
    if (state.promoted) return `No update of ${title} is running: its newest version is fully promoted. rollback_app deploys an older one.`;
    const effects = [
      "All users get the previous version, and the pods of the newest one are stopped.",
      "Git and the deployed manifests stay as they are. Argo CD shows the app as Degraded until retry_rollout or another deployment.",
    ];
    return planRolloutChange(app, view, { noun: "abort", action: "abort", effects, stops: true }, ctx);
  });
}
