import { describeHealth } from "@/app-outcome.js";
import { isSettled, judgeRollout } from "@/app-state.js";
import type { AppState } from "@/app-state.js";
import type { Application } from "@/argocd-model.js";
import { rolloutActionRequest } from "@/change-requests.js";
import { ToolError } from "@/errors.js";
import type { RolloutChange } from "@/interfaces/rollout-change.js";
export type { RolloutChange } from "@/interfaces/rollout-change.js";
import type { ToolContext } from "@/interfaces/tools.js";
import { describeResource } from "@/resource-lookup.js";
import { describePromotion } from "@/rollout.js";
import type { RolloutState } from "@/rollout.js";
import { describeRolloutView, readRolloutView, selectRollout } from "@/rollout-view.js";
import type { RolloutView } from "@/rollout-view.js";
import type { ChangePlan, ChangeReport } from "@/run-change.js";

export async function openRollout(app: Application, name: string | undefined, ctx: ToolContext): Promise<RolloutView> {
  const nodes = await ctx.client.getResourceTree(app.name, ctx.signal);
  const view = await readRolloutView(selectRollout(nodes, app.name, name), nodes, app.name, ctx);
  if (!view.state.observed) {
    throw new ToolError(`Argo Rollouts has not reacted to the latest change of ${describeResource(view.rollout)} yet. Try again in a few seconds.`);
  }
  return view;
}

export async function planRolloutChange(app: Application, view: RolloutView, change: RolloutChange, ctx: ToolContext): Promise<ChangePlan> {
  const { client, signal } = ctx;
  const { rollout, state } = view;
  const { action, noun, effects } = change;
  const [actions, version] = await Promise.all([client.getActions(app.name, rollout, signal), client.getVersion(signal)]);
  const offered = actions.filter(({ disabled }) => !disabled).map(({ name }) => name);
  if (!offered.includes(action)) {
    throw new ToolError(`Argo CD does not offer "${action}" for ${describeResource(rollout)} now, only: ${offered.join(", ") || "nothing"}.`);
  }
  const title = `${noun} of ${describeResource(rollout)}`;
  const before = toFingerprint(state);
  const findState = ({ rollouts }: AppState): RolloutState | undefined => rollouts.find(({ state: { uid } }) => uid === state.uid)?.state;
  return {
    title,
    preview: [...describeRolloutView(view), ...effects],
    basis: [action, before, effects],
    request: rolloutActionRequest(app.name, rollout, action, version),
    rollout,
    isVisible: (next) => {
      const now = findState(next);
      return now !== undefined && toFingerprint(now) !== before;
    },
    isDone: (next, previous) => {
      const now = findState(next);
      return now !== undefined && judgeRollout(now) !== "progressing" && isSettled(next, previous);
    },
    report: async (next) => {
      const now = findState(next);
      if (!now) throw new ToolError(`${describeResource(rollout)} no longer exists.`);
      const nodes = await client.getResourceTree(app.name, signal);
      const lines = describeRolloutView(await readRolloutView(rollout, nodes, app.name, ctx));
      const { headline, failed, isExpected } = conclude(title, now, change);
      return { lines: [headline, ...lines, ...(isExpected ? [] : await describeHealth(next, ctx))], failed };
    },
  };
}

/** `isExpected`: the state of the Rollout already tells everything about the health of the app. */
function conclude(title: string, state: RolloutState, { stops }: RolloutChange): { headline: string; isExpected: boolean } & Pick<ChangeReport, "failed"> {
  if (stops) {
    const headline = state.aborted
      ? `The ${title} is done. Argo CD shows the app as Degraded until retry_rollout or another deployment.`
      : `The ${title} did not last: ${describePromotion(state)}.`;
    return { headline, isExpected: state.aborted, failed: !state.aborted };
  }
  switch (judgeRollout(state)) {
    case "healthy":
      return { headline: `The ${title} is done. All users get the newest version.`, isExpected: false, failed: false };
    case "waiting":
      return { headline: `After the ${title} it went on until the next pause.`, isExpected: true, failed: false };
    case "progressing":
      return { headline: `After the ${title} it is still rolling out.`, isExpected: false, failed: false };
    default:
      return { headline: `After the ${title} it failed: ${state.message || state.phase}`, isExpected: false, failed: true };
  }
}

/** What an action on the Rollout can change. */
function toFingerprint({ uid, servingHash, newestHash, currentStep, aborted, pause }: RolloutState): string {
  return JSON.stringify([uid, servingHash, newestHash, currentStep, aborted, pause && [pause.reasons, pause.since]]);
}
