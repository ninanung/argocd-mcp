import type { ResourceRef } from "@/interfaces/argocd-client.js";
import type { AppResource, Application } from "@/interfaces/argocd-model.js";
import type { RolloutState } from "@/interfaces/rollout.js";

/** `blocked`: Argo CD accepted the operation but a sync window keeps it from running. */
export type OperationVerdict = "none" | "running" | "blocked" | "failed" | "done";

/** `waiting`: a Rollout goes on only after a promotion. */
export type HealthVerdict = "healthy" | "progressing" | "waiting" | "degraded" | "suspended" | "missing" | "unknown";

export interface LiveRollout {
  resource: Pick<AppResource, "group" | "version" | "kind" | "namespace" | "name">;
  state: RolloutState;
}

export interface LookOptions {
  /** The Rollout that is being changed. */
  focus?: ResourceRef;
  /** A pause that ends by itself before this time counts as progress. */
  waitUntil?: number;
}

/** One look at an app. */
export interface AppState {
  app: Application;
  /** Only the ones that are not healthy, and the one that is being changed. */
  rollouts: LiveRollout[];
  operation: OperationVerdict;
  health: HealthVerdict;
}
