import type { ResourceNode } from "@/interfaces/argocd-model.js";
import type { RolloutState } from "@/interfaces/rollout.js";

export interface RolloutVersion {
  /** Pod template hash. */
  hash: string;
  /** Null when its ReplicaSet no longer exists. */
  pods: {
    healthy: number;
    total: number;
    createdAt: string | null;
    images: string[];
    /** When Argo Rollouts stops them. Null when no end is planned. */
    keptUntil: string | null;
  } | null;
}

export interface RolloutView {
  rollout: ResourceNode;
  state: RolloutState;
  serving: RolloutVersion;
  /** Null when the newest version serves the users already. */
  newest: RolloutVersion | null;
  /** The other versions that still have pods. */
  others: RolloutVersion[];
}
