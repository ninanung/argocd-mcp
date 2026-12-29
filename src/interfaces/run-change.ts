import type { AppState } from "@/interfaces/app-state.js";
import type { ChangeRequest, ResourceRef } from "@/interfaces/argocd-client.js";
import type { Application } from "@/interfaces/argocd-model.js";

export interface ChangeReport {
  lines: string[];
  /** The change was made but did not lead to a working state. */
  failed: boolean;
}

/** Everything about one change before it is made. */
export interface ChangePlan {
  /** Fits into "Preview of the …", e.g. `sync of storefront`. */
  title: string;
  /** What has to be known before the change is made. */
  preview: string[];
  /** What must still be the same when the change is made. */
  basis: unknown;
  request: ChangeRequest;
  /** The Rollout that is changed, if it is one. */
  rollout?: ResourceRef;
  /** Whether the app shows that Argo CD carried out the request. */
  isVisible: (state: AppState) => boolean;
  /** Whether there is nothing left to wait for. */
  isDone: (state: AppState, previous: AppState | null) => boolean;
  report: (state: AppState) => Promise<ChangeReport>;
}

/** Returns a sentence instead of a plan when there is nothing to do. */
export type PlanMaker = (app: Application, confirming: boolean) => Promise<ChangePlan | string>;

export interface SentChange {
  plan: ChangePlan;
  /** Why it is not known how Argo CD answered; null when it accepted the request. */
  lostAnswer: string | null;
}
