import type { AppResource, ResourceNode } from "@/interfaces/argocd-model.js";

export interface MergedResource {
  resource: AppResource;
  /** Null when the resource is not in the cluster. */
  node: ResourceNode | null;
}
