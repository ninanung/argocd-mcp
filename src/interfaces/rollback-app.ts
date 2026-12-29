import type { DeployedVersion } from "@/interfaces/commit-lookup.js";

/** What a rollback takes the place of. */
export interface ReplacedVersion extends DeployedVersion {
  label: "runs now" | "tried last";
}
