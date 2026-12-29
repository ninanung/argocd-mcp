import type { RolloutAction } from "@/change-requests.js";
import { ToolError } from "@/errors.js";
import { formatDuration } from "@/format.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { describeResource } from "@/resource-lookup.js";
import { openRollout, planRolloutChange } from "@/rollout-change.js";
import type { RolloutView } from "@/rollout-view.js";
import { describePromotion } from "@/rollout.js";
import type { RolloutState } from "@/rollout.js";
import { runChange } from "@/run-change.js";
import type { ToolArgs } from "@/tool-args.js";

export async function handlePromoteRollout(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  return runChange(args, ctx, async (app) => {
    const view = await openRollout(app, args.string("name"), ctx);
    const { rollout, state } = view;
    const title = describeResource(rollout);
    if (state.promoted) return `The newest version of ${title} is fully promoted already.`;
    if (state.aborted) throw new ToolError(`The update of ${title} was aborted, so nothing waits for a promotion. retry_rollout starts it again.`);
    if (!state.pause) throw new ToolError(`Nothing of ${title} waits for a promotion now: ${describePromotion(state)}.`);
    const action = chooseAction(state, args.string("to"));
    const effects = [...describeWarnings(view), describeEffect(state, action)];
    return planRolloutChange(app, view, { noun: "promotion", action, effects }, ctx);
  });
}

/** Only a canary can have steps after the pause, and then the user has to say how far it should go. */
function chooseAction({ steps, currentStep }: RolloutState, to: string | undefined): RolloutAction {
  if (to === "full") return "promote-full";
  if (to === "next") return "resume";
  if (to) throw new ToolError('"to" must be next or full.');
  const rest = steps.slice(currentStep + 1);
  if (rest.length === 0) return "resume";
  throw new ToolError(
    `This canary has steps left: ${rest.join(" → ")}. Ask the user how far to go, unless they said so already. Then pass to: "next" for going on until the next pause, or to: "full" for skipping all of them.`
  );
}

function describeEffect({ strategy, steps, currentStep, previousKeptSeconds }: RolloutState, action: RolloutAction): string {
  if (action === "promote-full") return "All users get the newest version. What is left of the steps, pauses and analysis runs is skipped.";
  if (strategy === "BlueGreen") {
    return `All users get the newest version at once. The pods of the previous version stay for ${describeSeconds(previousKeptSeconds ?? 0)}.`;
  }
  const rest = steps.slice(currentStep + 1);
  return rest.length > 0 ? `The canary goes on with: ${rest.join(" → ")}` : "This was the last pause: all users get the newest version.";
}

function describeSeconds(seconds: number): string {
  return seconds >= 60 && seconds % 60 === 0 ? formatDuration(seconds) : `${seconds}s`;
}

function describeWarnings({ newest }: RolloutView): string[] {
  if (!newest) return [];
  const { pods } = newest;
  if (!pods || pods.total === 0) return ["Warning: the newest version has no pods."];
  return pods.healthy < pods.total ? [`Warning: only ${pods.healthy} of ${pods.total} pods of the newest version are healthy.`] : [];
}
