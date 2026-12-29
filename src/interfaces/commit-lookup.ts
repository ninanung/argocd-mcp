import type { AppSource } from "@/interfaces/argocd-model.js";

export interface DeployedVersion {
  /** One per source. */
  revisions: string[];
  sources: AppSource[];
  /** Set for a past deployment, whose sources can differ from the current ones. */
  historyId?: number;
}
