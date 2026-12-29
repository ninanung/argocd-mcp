import type { ManagedResource } from "@/argocd-model.js";
import type { ChangeWording, ResourceChange } from "@/interfaces/resource-diff.js";
export type { ChangeWording, ResourceChange } from "@/interfaces/resource-diff.js";
import { diffJson, formatChange } from "@/json-diff.js";
import type { FieldChange } from "@/json-diff.js";
import { describeResource } from "@/resource-lookup.js";

const MAX_FIELDS = 50;
const MAX_LIST_CHARS = 20_000;
const IMAGE_FIELD = /\b(?:containers|initContainers)\[([^\]]+)\]\.image$/;

/** Leaves out the resources that stay as they are. The order is always the same. */
export function compareResources(resources: ManagedResource[], wording: ChangeWording): ResourceChange[] {
  const changes = resources.map((resource) => compareResource(resource, wording)).filter((change) => change !== null);
  return changes.sort((a, b) => describeResource(a.resource).localeCompare(describeResource(b.resource)));
}

/** Cut between resources, so that the text after the list is never lost. */
export function describeChanges(changes: ResourceChange[]): string[] {
  const lines: string[] = [];
  let length = 0;
  for (const { text } of changes) {
    length += text.length;
    if (length > MAX_LIST_CHARS) {
      const rest = changes.length - lines.length;
      return [...lines, `… ${rest} more changed ${rest === 1 ? "resource" : "resources"}, too long to show here; get_app_diff can show one at a time`];
    }
    lines.push(text);
  }
  return lines;
}

/** The part of a change that most people look for first. */
export function describeImageChanges(changes: ResourceChange[]): string[] {
  return changes.flatMap(({ resource, fields }) =>
    fields.flatMap(({ path, before, after }) => {
      const container = path.match(IMAGE_FIELD)?.[1];
      return container ? [`image of ${describeResource(resource)}, container ${container}: ${String(before)} → ${String(after)}`] : [];
    })
  );
}

function compareResource(resource: ManagedResource, wording: ChangeWording): ResourceChange | null {
  const { kind, namespace, name, live, desired } = resource;
  const [identity, title] = [{ kind, namespace, name }, describeResource(resource)];
  if (live === null && desired === null) return null;
  if (desired === null) return { resource: identity, type: "leftover", fields: [], desired, text: `- ${title}: ${wording.leftover}` };
  const fields = diffJson(live, desired);
  if (live === null) return { resource: identity, type: "create", fields, desired, text: `+ ${title}: ${wording.create}` };
  if (fields.length === 0) return null;
  return { resource: identity, type: "update", fields, desired, text: [`~ ${title}`, ...describeFields(fields)].join("\n") };
}

function describeFields(fields: FieldChange[]): string[] {
  const lines = fields.slice(0, MAX_FIELDS).map((field) => `    ${formatChange(field).replaceAll("\n", "\n    ")}`);
  return fields.length > MAX_FIELDS ? [...lines, `    … ${fields.length - MAX_FIELDS} more fields`] : lines;
}
