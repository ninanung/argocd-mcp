import type { AppResource, ResourceNode } from "@/argocd-model.js";
import type { MergedResource } from "@/interfaces/resource-list.js";
export type { MergedResource } from "@/interfaces/resource-list.js";
import { describeResource } from "@/resource-lookup.js";

/** Git-managed resources know their sync status, live ones their health; neither list has everything. */
export function mergeResources(managed: AppResource[], nodes: ResourceNode[]): MergedResource[] {
  const rest = new Map(nodes.map((node) => [toKey(node), node]));
  const merged = managed.map((resource): MergedResource => {
    const node = rest.get(toKey(resource)) ?? null;
    rest.delete(toKey(resource));
    return { resource: { ...resource, health: node?.health ?? resource.health }, node };
  });
  for (const node of rest.values()) {
    const { group, version, kind, namespace, name, health } = node;
    merged.push({ resource: { group, version, kind, namespace, name, health, sync: "", requiresPruning: false, hook: false }, node });
  }
  return merged.sort((a, b) => describeResource(a.resource).localeCompare(describeResource(b.resource)));
}

export function describeMerged({ resource, node }: MergedResource): string {
  const { health } = resource;
  const details = [
    health ? `${health.status}${health.message ? ` (${health.message})` : ""}` : "",
    resource.sync,
    node ? "" : "not in the cluster",
    resource.requiresPruning ? "no longer in Git" : "",
    resource.hook ? "hook" : "",
    ...Object.entries(node?.info ?? {}).map(([name, value]) => `${name} ${value}`),
    node && node.images.length > 0 ? `images ${node.images.join(", ")}` : "",
  ].filter(Boolean);
  return `- ${describeResource(resource)}${details.length > 0 ? `: ${details.join(", ")}` : ""}`;
}

function toKey(resource: { group: string; kind: string; namespace: string; name: string }): string {
  return [resource.group, resource.kind, resource.namespace, resource.name].join("/");
}
