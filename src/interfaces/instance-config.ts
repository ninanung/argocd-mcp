import type { ChangeScope } from "@/interfaces/change-policy.js";

export interface InstanceConfig {
  name: string;
  url: string;
  token?: string;
  username?: string;
  password?: string;
  /** Without it nothing can be changed on this instance. */
  changes?: ChangeScope;
}

export interface LoadedInstances {
  instances: InstanceConfig[];
  defaultName: string;
  /** Lower-cased alias to app name. */
  aliases: Map<string, string>;
  filePath: string;
  fileMtimeMs: number | null;
}
