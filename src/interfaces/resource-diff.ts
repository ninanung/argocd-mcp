import type { ManagedResource } from "@/interfaces/argocd-model.js";
import type { FieldChange } from "@/interfaces/json-diff.js";

export interface ResourceChange {
  resource: Pick<ManagedResource, "kind" | "namespace" | "name">;
  /** `leftover`: exists only on the old side. */
  type: "create" | "update" | "leftover";
  /** Empty for a leftover. */
  fields: FieldChange[];
  /** The whole resource after the change. Null for a leftover. */
  desired: unknown;
  text: string;
}

export interface ChangeWording {
  create: string;
  leftover: string;
}
