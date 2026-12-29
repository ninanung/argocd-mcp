import type { RolloutAction } from "@/interfaces/change-requests.js";

export interface RolloutChange {
  /** Fits into "The … of Rollout x", e.g. `promotion`. */
  noun: string;
  action: RolloutAction;
  /** What the action leads to, shown after the state of the Rollout. */
  effects: string[];
  /** The action ends the update instead of going on with it. */
  stops?: boolean;
}
