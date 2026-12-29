import type { ArgocdClient, ResourceRef } from "@/argocd-client.js";
import type { Application } from "@/argocd-model.js";
import { ApiError } from "@/errors.js";
import { toMillis } from "@/format.js";
import type { AppState, HealthVerdict, LiveRollout, LookOptions, OperationVerdict } from "@/interfaces/app-state.js";
export type { AppState, HealthVerdict, LiveRollout, LookOptions, OperationVerdict } from "@/interfaces/app-state.js";
import { readRollout } from "@/rollout.js";
import type { RawRollout, RolloutState } from "@/rollout.js";

const MAX_ROLLOUTS = 5;
/** A pause that ends by itself later than this is reported instead of waited for. */
const SHORT_PAUSE_MS = 60_000;

/**
 * Argo CD takes the health of a resource from a cache that is a moment behind. Rollouts are therefore read from the
 * cluster: `focus` always, others while they are not healthy.
 */
export async function readAppState(client: ArgocdClient, name: string, signal: AbortSignal, { focus, waitUntil }: LookOptions = {}): Promise<AppState> {
  const app = await client.getApplication(name, signal);
  const unhealthy = app.resources.filter(
    (r) => r.kind === "Rollout" && !["Healthy", "Missing"].includes(r.health?.status ?? "Healthy") && !(focus && isSame(r, focus))
  );
  const refs = [...(focus ? [focus] : []), ...unhealthy].slice(0, MAX_ROLLOUTS);
  const found = await Promise.all(refs.map((ref) => readLiveRollout(client, name, ref, signal)));
  const rollouts = found.filter((rollout) => rollout !== null);
  return { app, rollouts, operation: judgeOperation(app), health: judgeHealth(app, rollouts, waitUntil) };
}

export function judgeOperation({ operation, busy, comparedAt }: Application): OperationVerdict {
  if (busy) return operation?.message.includes("blocked by sync window") ? "blocked" : "running";
  if (!operation) return "none";
  // Until the comparison that follows an operation, the app still shows the health and sync status from before it.
  if (operation.finishedAt && comparedAt && toMillis(comparedAt) < toMillis(operation.finishedAt)) return "running";
  return operation.phase === "Succeeded" ? "done" : "failed";
}

export function judgeRollout(state: RolloutState, waitUntil = Date.now() + SHORT_PAUSE_MS): HealthVerdict {
  if (!state.observed) return "progressing";
  if (state.aborted || state.phase === "Degraded") return "degraded";
  if (state.pause) {
    const { endsAt } = state.pause;
    return endsAt && toMillis(endsAt) < waitUntil ? "progressing" : "waiting";
  }
  return state.promoted && state.phase === "Healthy" ? "healthy" : "progressing";
}

function judgeHealth(app: Application, rollouts: LiveRollout[], waitUntil?: number): HealthVerdict {
  const verdicts = rollouts.map(({ state }) => judgeRollout(state, waitUntil));
  if (verdicts.includes("waiting")) return "waiting";
  const othersProgress = app.resources.some(
    (r) => r.health?.status === "Progressing" && !rollouts.some(({ resource }) => isSame(r, resource))
  );
  if (othersProgress || verdicts.includes("progressing")) return "progressing";
  switch (app.health.status) {
    case "Healthy":
      return "healthy";
    case "Progressing":
      return "progressing";
    case "Degraded":
      return "degraded";
    case "Suspended":
      return "suspended";
    case "Missing":
      return "missing";
    default:
      return "unknown";
  }
}

/** A single look can still show the health from before a change, so all but a waiting Rollout has to be seen twice. */
export function isSettled(state: AppState, previous: AppState | null): boolean {
  if (state.health === "waiting") return true;
  return state.health !== "progressing" && state.health === previous?.health;
}

/** Null when Argo CD does not know the Rollout (yet). */
async function readLiveRollout(client: ArgocdClient, app: string, ref: ResourceRef, signal: AbortSignal): Promise<LiveRollout | null> {
  const { group, version, kind, namespace, name } = ref;
  try {
    const manifest = (await client.getManifest(app, ref, signal)) as RawRollout;
    return { resource: { group, version, kind, namespace, name }, state: readRollout(manifest) };
  } catch (err) {
    if (err instanceof ApiError && err.status < 500) return null;
    throw err;
  }
}

function isSame(a: { kind: string; namespace: string; name: string }, b: { kind: string; namespace: string; name: string }): boolean {
  return a.kind === b.kind && a.namespace === b.namespace && a.name === b.name;
}
