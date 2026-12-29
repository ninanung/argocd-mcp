import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { describeResource } from "@/resource-lookup.js";
import { openRollout, planRolloutChange } from "@/rollout-change.js";
import { isKept } from "@/rollout-view.js";
import { runChange } from "@/run-change.js";
import type { ToolArgs } from "@/tool-args.js";

export async function handleRetryRollout(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  return runChange(args, ctx, async (app) => {
    const view = await openRollout(app, args.string("name"), ctx);
    const { rollout, state, newest } = view;
    if (!state.aborted) return `The update of ${describeResource(rollout)} was not aborted, so there is nothing to retry.`;
    // Argo Rollouts takes running pods of the newest version as a reason to skip the pause.
    const isAtOnce = state.strategy === "BlueGreen" && newest !== null && isKept(newest);
    const effect = isAtOnce
      ? "The pods of the newest version still run, so all users get it at once, without another pause for a promotion."
      : "The update to the newest version starts again from the beginning, with all its steps and pauses.";
    return planRolloutChange(app, view, { noun: "retry", action: "retry", effects: [effect] }, ctx);
  });
}
