import type { ResourceNode } from "@/argocd-model.js";
import { ToolError } from "@/errors.js";
import { suggestClosest } from "@/fuzzy-match.js";
import type { ResourceQuery } from "@/interfaces/resource-lookup.js";
import type { ToolArgs } from "@/tool-args.js";

const MAX_LISTED = 20;

export function readResourceQuery(args: ToolArgs, name: string): ResourceQuery {
  return { name, kind: args.string("kind"), namespace: args.string("namespace"), group: args.string("group") };
}

/** Finds exactly one live resource, or explains which ones could have been meant. */
export function findResource(nodes: ResourceNode[], query: ResourceQuery): ResourceNode {
  const found = nodes.filter(
    (node) =>
      node.name === query.name &&
      equals(node.kind, query.kind) &&
      equals(node.namespace, query.namespace) &&
      equals(node.group, query.group)
  );
  if (found.length === 1) return found[0];
  if (found.length > 1) {
    throw new ToolError(`Several resources are named "${query.name}". Add kind, namespace or group: ${listNames(found)}.`);
  }
  const candidates = nodes.filter((node) => equals(node.kind, query.kind));
  const similar = suggestClosest(query.name, [...new Set(candidates.map((node) => node.name))]);
  const listed = similar.length > 0 ? candidates.filter((node) => similar.includes(node.name)) : candidates;
  const hint = listed.length > 0 ? `Live resources: ${listNames(listed)}.` : "Use list_resources to see what the app has.";
  throw new ToolError(`This app has no live ${query.kind ?? "resource"} named "${query.name}". ${hint}`);
}

export function describeResource(resource: { kind: string; namespace: string; name: string }): string {
  return `${resource.kind} ${resource.namespace ? `${resource.namespace}/` : ""}${resource.name}`;
}

function listNames(nodes: ResourceNode[]): string {
  const names = nodes.slice(0, MAX_LISTED).map(describeResource).join(", ");
  return nodes.length > MAX_LISTED ? `${names} and ${nodes.length - MAX_LISTED} more` : names;
}

function equals(value: string, wanted: string | undefined): boolean {
  return wanted === undefined || value.toLowerCase() === wanted.toLowerCase();
}
