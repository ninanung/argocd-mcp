import { formatTime, parseDuration } from "@/format.js";
import type { PodTemplate, RawRollout, RolloutState, RolloutStep } from "@/interfaces/rollout.js";
export type { PodTemplate, RawRollout, RolloutState } from "@/interfaces/rollout.js";

// Set by Argo Rollouts when a BlueGreen rollout does not say how long.
const DEFAULT_SCALE_DOWN_DELAY_SEC = 30;

export function readRollout(manifest: RawRollout): RolloutState {
  const { spec = {}, status = {} } = manifest;
  const { blueGreen, canary } = spec.strategy ?? {};
  const stable = status.stableRS ?? "";
  const newestHash = status.currentPodHash ?? "";
  return {
    uid: manifest.metadata?.uid ?? "",
    observed: isObserved(manifest),
    strategy: blueGreen ? "BlueGreen" : canary ? "Canary" : "unknown",
    phase: status.phase ?? "Unknown",
    message: status.message ?? "",
    servingHash: (blueGreen && status.blueGreen?.activeSelector) || stable,
    newestHash,
    promoted: newestHash !== "" && newestHash === stable,
    aborted: status.abort ?? false,
    pause: readPause(manifest),
    steps: (canary?.steps ?? []).map(describeStep),
    currentStep: status.currentStepIndex ?? 0,
    previousKeptSeconds: blueGreen ? (blueGreen.scaleDownDelaySeconds ?? DEFAULT_SCALE_DOWN_DELAY_SEC) : null,
  };
}

export function describePromotion(state: RolloutState): string {
  if (state.promoted) return "not needed; the newest version is fully promoted";
  if (state.aborted) return "the update was aborted; the previous version keeps serving";
  if (state.pause) {
    const { reasons, since, endsAt } = state.pause;
    const next = endsAt ? `continues by itself at ${formatTime(endsAt)}` : "nothing continues until someone promotes it";
    return `waiting (${reasons.join(", ")})${since ? ` since ${formatTime(since)}` : ""}; ${next}`;
  }
  if (state.strategy === "BlueGreen" && state.servingHash === state.newestHash) {
    return "done; the newest version already serves users and the rollout is finishing";
  }
  return "not waiting; the newest version is still rolling out";
}

/** `web: registry.example.com/web:1.4.0` */
export function listImages(template: PodTemplate | undefined): string[] {
  return (template?.spec?.containers ?? []).map(({ name, image }) => `${name}: ${image}`);
}

/** The same check that Argo CD makes before it trusts the status of a Rollout. */
function isObserved({ metadata = {}, spec = {}, status = {} }: RawRollout): boolean {
  const seen = Number(status.observedGeneration ?? NaN);
  const current = metadata.generation ?? 0;
  if (seen < current) return false;
  if (!spec.workloadRef || !metadata.annotations) return true;
  return metadata.annotations["rollout.argoproj.io/workload-generation"] === status.workloadObservedGeneration;
}

function readPause({ spec = {}, status = {} }: RawRollout): RolloutState["pause"] {
  const conditions = status.pauseConditions ?? [];
  if (conditions.length === 0) return spec.paused ? { reasons: ["paused by hand"], since: null, endsAt: null } : null;
  const since = conditions[0].startTime ?? null;
  const seconds = conditions.length === 1 ? getPauseSeconds({ spec, status }, conditions[0].reason) : null;
  return {
    reasons: conditions.map((c) => c.reason ?? "unknown reason"),
    since,
    endsAt: since && seconds ? new Date(Date.parse(since) + seconds * 1000).toISOString() : null,
  };
}

/** Null when the rollout stays paused until someone promotes it. */
function getPauseSeconds({ spec = {}, status = {} }: RawRollout, reason: string | undefined): number | null {
  if (reason === "BlueGreenPause") {
    const { autoPromotionEnabled, autoPromotionSeconds } = spec.strategy?.blueGreen ?? {};
    return autoPromotionEnabled === false ? null : (autoPromotionSeconds ?? null);
  }
  if (reason === "CanaryPauseStep") {
    const duration = spec.strategy?.canary?.steps?.[status.currentStepIndex ?? 0]?.pause?.duration;
    return duration === undefined ? null : parseDuration(duration);
  }
  return null;
}

function describeStep(step: RolloutStep): string {
  if (step.setWeight !== undefined) return `send ${step.setWeight}% to the new version`;
  if (step.pause) return step.pause.duration === undefined ? "pause until promoted" : `pause ${step.pause.duration}`;
  return Object.keys(step)[0] ?? "unknown step";
}
