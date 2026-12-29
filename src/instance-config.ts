import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseChangeScope } from "@/change-policy.js";
import { errorMessage, ToolError } from "@/errors.js";
import type { InstanceConfig, LoadedInstances } from "@/interfaces/instance-config.js";
export type { InstanceConfig, LoadedInstances } from "@/interfaces/instance-config.js";
import { logger } from "@/logger.js";
import { isSafeForCredentials } from "@/safe-url.js";

const TEXT_FIELDS = ["name", "url", "token", "username", "password"];
const INSTANCE_FIELDS = [...TEXT_FIELDS, "changes"];

export function getDataDir(): string {
  return path.join(os.homedir(), ".argocd-mcp");
}

export function getInstancesFilePath(): string {
  const configured = process.env.ARGOCD_INSTANCES_FILE;
  return configured ? resolveUserPath(configured) : path.join(getDataDir(), "instances.json");
}

/** Expands a leading `~/`, which no shell does for paths that come from an MCP client config. */
export function resolveUserPath(value: string): string {
  return value.startsWith("~/") ? path.join(os.homedir(), value.slice(2)) : path.resolve(value);
}

export function getFileMtime(filePath: string): number | null {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return null;
  }
}

export function loadInstances(): LoadedInstances {
  const filePath = getInstancesFilePath();
  const fileMtimeMs = getFileMtime(filePath);
  if (fileMtimeMs === null) throw new ToolError(`No Argo CD instance is registered yet. ${setupGuide(filePath)}`);

  const parsed = readConfig(filePath);
  const entries = Array.isArray(parsed) ? { instances: parsed } : parsed;
  if (!isRecord(entries) || !Array.isArray(entries.instances) || entries.instances.length === 0) {
    throw new ToolError(`${filePath} has no instances. ${setupGuide(filePath)}`);
  }

  const instances = entries.instances.map((raw, i) => parseInstance(raw, `${filePath}, instance #${i + 1}`));
  assertUniqueNames(instances, filePath);
  warnIfReadableByOthers(filePath, instances);
  return {
    instances,
    defaultName: resolveDefault(entries.default, instances, filePath),
    aliases: parseAliases(entries.aliases, filePath),
    filePath,
    fileMtimeMs,
  };
}

function setupGuide(filePath: string): string {
  return [
    `Create ${filePath} like this:`,
    '{"default": "dev", "instances": [{"name": "dev", "url": "https://argocd.example.com"}]}',
    'With only "name" and "url", sign-in happens in the browser (SSO). To use a token or a local Argo CD account instead, add "token", or "username" and "password".',
    "The file is read again automatically; no restart is needed.",
  ].join("\n");
}

function readConfig(filePath: string): unknown {
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    throw new ToolError(`Cannot read ${filePath}: ${errorMessage(err)}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // JSON.parse errors quote the file, which may hold credentials.
    throw new ToolError(`${filePath} is not valid JSON. ${setupGuide(filePath)}`);
  }
}

function parseInstance(raw: unknown, where: string): InstanceConfig {
  if (!isRecord(raw)) throw new ToolError(`${where}: must be an object.`);
  const unknownFields = Object.keys(raw).filter((key) => !INSTANCE_FIELDS.includes(key));
  if (unknownFields.length > 0) {
    throw new ToolError(`${where}: unknown field ${unknownFields.join(", ")}. Allowed: ${INSTANCE_FIELDS.join(", ")}.`);
  }
  for (const field of TEXT_FIELDS) {
    if (raw[field] !== undefined && (typeof raw[field] !== "string" || raw[field].trim() === "")) {
      throw new ToolError(`${where}: "${field}" must be a non-empty string. Remove the field if it is not used.`);
    }
  }
  const { name, url, token, username, password } = raw as Partial<InstanceConfig>;
  if (!url) throw new ToolError(`${where}: "url" is required.`);
  if (!username !== !password) throw new ToolError(`${where}: "username" and "password" must be set together.`);
  const parsedUrl = parseUrl(url, where);
  return {
    name: name?.trim() ?? parsedUrl.hostname,
    url: toBaseUrl(parsedUrl),
    token: token?.trim(),
    username,
    password,
    changes: parseChangeScope(raw.changes, where),
  };
}

function parseUrl(value: string, where: string): URL {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new ToolError(`${where}: "url" is not a valid address.`);
  }
  if (url.username || url.password) throw new ToolError(`${where}: put credentials in their own fields, not in "url".`);
  if (!isSafeForCredentials(url)) {
    throw new ToolError(`${where}: "url" must start with https:// (http:// is accepted for localhost only).`);
  }
  return url;
}

function toBaseUrl(url: URL): string {
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function parseAliases(raw: unknown, filePath: string): Map<string, string> {
  if (raw === undefined) return new Map();
  if (!isRecord(raw)) throw new ToolError(`${filePath}: "aliases" must be an object of alias to app name.`);
  return new Map(
    Object.entries(raw).map(([alias, app]) => {
      if (typeof app !== "string" || !app.trim()) throw new ToolError(`${filePath}: alias "${alias}" must name an app.`);
      return [alias.trim().toLowerCase(), app.trim()];
    })
  );
}

function resolveDefault(requested: unknown, instances: InstanceConfig[], filePath: string): string {
  if (requested === undefined) return instances[0].name;
  const match = instances.find((i) => typeof requested === "string" && i.name.toLowerCase() === requested.trim().toLowerCase());
  if (match) return match.name;
  throw new ToolError(`${filePath}: "default" must be one of: ${instances.map((i) => i.name).join(", ")}.`);
}

function assertUniqueNames(instances: InstanceConfig[], filePath: string): void {
  const names = instances.map((i) => i.name.toLowerCase());
  const duplicate = instances.find((_, i) => names.indexOf(names[i]) !== i);
  if (duplicate) throw new ToolError(`${filePath}: the instance name "${duplicate.name}" is used twice.`);
}

function warnIfReadableByOthers(filePath: string, instances: InstanceConfig[]): void {
  if (process.platform === "win32" || !instances.some((i) => i.token ?? i.password)) return;
  if ((fs.statSync(filePath).mode & 0o077) !== 0) {
    logger.warn(`${filePath} holds credentials but other users can read it. Run: chmod 600 ${filePath}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
