import { formatTime } from "@/format.js";
import type { ResourceChange } from "@/interfaces/resource-diff.js";
import type { RolloutForecast } from "@/interfaces/rollout-forecast.js";
export type { RolloutForecast } from "@/interfaces/rollout-forecast.js";
import type { ToolContext } from "@/interfaces/tools.js";
import { describeResource } from "@/resource-lookup.js";
import { isKept, readRolloutView } from "@/rollout-view.js";
import type { RolloutVersion, RolloutView } from "@/rollout-view.js";
import { listImages, readRollout } from "@/rollout.js";
import type { RawRollout } from "@/rollout.js";

/**
 * Tells when users get the version that a sync or a rollback brings. The settings of a Rollout alone do not answer
 * that: Argo Rollouts skips the pause of a BlueGreen update when the pods of that version still run.
 */
export async function forecastRollouts(app: string, changes: ResourceChange[], ctx: ToolContext): Promise<RolloutForecast[]> {
  const updates = changes.filter(
    ({ resource, type, fields }) => resource.kind === "Rollout" && type === "update" && fields.some(({ path }) => path.startsWith("spec.template."))
  );
  if (updates.length === 0) return [];
  const nodes = await ctx.client.getResourceTree(app, ctx.signal);
  const forecasts = await Promise.all(
    updates.map(async ({ resource: { name, namespace }, desired }) => {
      const rollout = nodes.find((node) => node.kind === "Rollout" && node.name === name && (!namespace || node.namespace === namespace));
      return rollout ? forecast(await readRolloutView(rollout, nodes, app, ctx), desired as RawRollout) : null;
    })
  );
  return forecasts.filter((found) => found !== null);
}

function forecast({ rollout, serving, newest, others }: RolloutView, target: RawRollout): RolloutForecast | null {
  const { strategy, steps } = readRollout(target);
  if (strategy === "unknown") return null;
  const images = listImages(target.spec?.template).join();
  const isTarget = ({ pods }: RolloutVersion): boolean => pods?.images.join() === images;
  const create = (course: RolloutForecast["course"], text: string): RolloutForecast => ({
    course,
    text: `${describeResource(rollout)} (${strategy}): ${text}`,
  });

  if (newest && isTarget(serving)) {
    const effect =
      strategy === "Canary"
        ? "this is the stable version. The running update ends, and all users get the stable version back without the steps."
        : "this version serves the users already. The running update ends without a change for them.";
    return create("unchanged", `judging by the images, ${effect}`);
  }
  const kept = strategy === "BlueGreen" ? others.find((version) => isKept(version) && isTarget(version)) : undefined;
  if (kept) {
    const limit = `That holds until ${formatTime(kept.pods?.keptUntil)}, when the pods are stopped.`;
    return create("at once", `judging by the images, pods of this version still run, so all users get it at once, without a pause for a promotion. ${limit}`);
  }
  const window = target.spec?.rollbackWindow ? " It has a rollback window, though, which can make it skip pauses and steps." : "";
  return create("as configured", `${strategy === "Canary" ? describeCanary(steps) : describeBlueGreen(target)}${window}`);
}

function describeCanary(steps: string[]): string {
  return steps.length > 0 ? `it goes through its steps: ${steps.join(" → ")}.` : "new pods replace the old ones without a pause.";
}

function describeBlueGreen({ spec }: RawRollout): string {
  const { autoPromotionEnabled, autoPromotionSeconds } = spec?.strategy?.blueGreen ?? {};
  const start = "new pods start next to the old ones.";
  if (autoPromotionEnabled === false) return `${start} Users get them only after a promotion (promote_rollout).`;
  return `${start} All users get them ${autoPromotionSeconds ? `${autoPromotionSeconds}s after they are ready` : "as soon as they are ready"}.`;
}
