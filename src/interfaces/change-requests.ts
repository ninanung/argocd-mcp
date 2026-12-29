export interface SyncRequest {
  /** One per source; empty to leave the choice to Argo CD. */
  revisions: string[];
  prune: boolean;
  /** Recognises the operation later. */
  marker: string;
}

/** Actions that Argo CD offers for a Rollout; the names are the ones of its API. */
export type RolloutAction = "resume" | "promote-full" | "abort" | "retry";
