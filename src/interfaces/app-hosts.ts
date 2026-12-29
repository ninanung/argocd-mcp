export interface RouteLookup {
  /** Hosts in the Istio routes, by app name. */
  hosts: Map<string, string[]>;
  /** What the lookup could not cover, in words for the user. */
  gap: string | null;
}
