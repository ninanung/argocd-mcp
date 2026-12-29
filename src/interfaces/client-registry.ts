import type { ArgocdClient } from "@/argocd-client.js";
import type { InstanceConfig, LoadedInstances } from "@/interfaces/instance-config.js";

export interface InstanceContext {
  name: string;
  config: InstanceConfig;
  client: ArgocdClient;
}

export interface ActiveSwitch {
  previous: InstanceContext;
  current: InstanceContext;
}

export interface RegistryState {
  /** By lower-cased name. */
  instances: Map<string, InstanceContext>;
  loaded: LoadedInstances;
}
