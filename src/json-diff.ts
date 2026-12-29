import type { FieldChange } from "@/interfaces/json-diff.js";
export type { FieldChange } from "@/interfaces/json-diff.js";

const MAX_VALUE_CHARS = 300;
const MAX_TEXT_LINES = 40;

type JsonObject = Record<string, unknown>;

export function diffJson(before: unknown, after: unknown): FieldChange[] {
  const changes: FieldChange[] = [];
  compare(before, after, "", changes);
  return changes;
}

export function formatChange({ path, before, after }: FieldChange): string {
  if (typeof before === "string" && typeof after === "string" && (before + after).includes("\n")) {
    return `${path}:\n${formatTextChange(before, after)}`;
  }
  return `${path}: ${formatValue(before)} → ${formatValue(after)}`;
}

function compare(before: unknown, after: unknown, path: string, changes: FieldChange[]): void {
  if (Object.is(before, after)) return;
  if (isObject(before) && isObject(after)) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      compare(before[key], after[key], joinPath(path, key), changes);
    }
    return;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    compareLists(before, after, path, changes);
    return;
  }
  changes.push({ path: path || "(whole resource)", before, after });
}

/** Lists such as containers, env and ports are matched by name, so an insertion is not reported as many edits. */
function compareLists(before: unknown[], after: unknown[], path: string, changes: FieldChange[]): void {
  const [oldItems, newItems] = [indexByName(before), indexByName(after)];
  if (!oldItems || !newItems) {
    for (let i = 0; i < Math.max(before.length, after.length); i++) compare(before[i], after[i], `${path}[${i}]`, changes);
    return;
  }
  for (const name of new Set([...oldItems.keys(), ...newItems.keys()])) {
    compare(oldItems.get(name), newItems.get(name), `${path}[${name}]`, changes);
  }
  const kept = [...oldItems.keys()].filter((name) => newItems.has(name));
  const keptNow = [...newItems.keys()].filter((name) => oldItems.has(name));
  if (kept.join("\n") !== keptNow.join("\n")) changes.push({ path: `${path} (order)`, before: kept, after: keptNow });
}

function indexByName(items: unknown[]): Map<string, unknown> | null {
  const byName = new Map<string, unknown>();
  for (const item of items) {
    if (!isObject(item) || typeof item.name !== "string" || byName.has(item.name)) return null;
    byName.set(item.name, item);
  }
  return byName;
}

function formatTextChange(before: string, after: string): string {
  const [oldLines, newLines] = [before.split("\n"), after.split("\n")];
  const shortest = Math.min(oldLines.length, newLines.length);
  let start = 0;
  while (start < shortest && oldLines[start] === newLines[start]) start++;
  let end = 0;
  while (end < shortest - start && oldLines.at(-1 - end) === newLines.at(-1 - end)) end++;
  const lines = [
    ...oldLines.slice(start, oldLines.length - end).map((line) => `  - ${line}`),
    ...newLines.slice(start, newLines.length - end).map((line) => `  + ${line}`),
  ];
  const cut = lines.length > MAX_TEXT_LINES ? [...lines.slice(0, MAX_TEXT_LINES), `  … ${lines.length - MAX_TEXT_LINES} more lines`] : lines;
  return [`  from line ${start + 1}`, ...cut].join("\n");
}

function formatValue(value: unknown): string {
  if (value === undefined) return "(absent)";
  const text = JSON.stringify(value);
  return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS)}… (${text.length} characters)` : text;
}

function joinPath(path: string, key: string): string {
  if (!/^[\w-]+$/.test(key)) return `${path}["${key}"]`;
  return path ? `${path}.${key}` : key;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
