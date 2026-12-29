import { ToolError } from "@/errors.js";
import type { ChangeScope } from "@/interfaces/change-policy.js";
export type { ChangeScope } from "@/interfaces/change-policy.js";
import type { InstanceConfig } from "@/interfaces/instance-config.js";

const SCOPE_FIELDS = ["apps", "projects"];
const EXAMPLE = '{"apps": ["storefront"]}';
const RESOURCE_NAME = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

/**
 * Decides which apps this process may change. What the instances file allowed at the start is the most that it
 * ever allows: an agent that edits the file cannot give itself more, but a user can take something away at once.
 */
export class ChangePolicy {
  private readonly atStart: Map<string, ChangeScope>;

  constructor(instances: InstanceConfig[]) {
    this.atStart = new Map(instances.flatMap((instance) => (instance.changes ? [[toKey(instance), instance.changes]] : [])));
  }

  /** Whether the tools that change something are offered at all. */
  get enabled(): boolean {
    return this.atStart.size > 0;
  }

  describe(instance: InstanceConfig): string {
    const { changes } = instance;
    if (!changes) return "switched off";
    const atStart = this.atStart.get(toKey(instance));
    const added = [
      ...changes.apps.filter((name) => !atStart?.apps.includes(name)),
      ...changes.projects.filter((name) => !atStart?.projects.includes(name)),
    ];
    const pending = added.length > 0 ? ` (${added.join(", ")} only after a restart of argocd-mcp)` : "";
    return `allowed for ${describeScope(changes)}${pending}`;
  }

  assertAllowed(instance: InstanceConfig, app: { name: string; project: string }, filePath: string): void {
    if (!allows(instance.changes, app)) {
      const reason = instance.changes
        ? `Changes on "${instance.name}" are allowed only for ${describeScope(instance.changes)}. ${app.name} (project ${app.project}) is not among them.`
        : `Changes are switched off for "${instance.name}".`;
      throw new ToolError(
        `${reason} Only the user should change that: in ${filePath}, "changes" of this instance lists the apps, for example "changes": ${EXAMPLE}. Then argocd-mcp has to be restarted.`
      );
    }
    if (!allows(this.atStart.get(toKey(instance)), app)) {
      throw new ToolError(`Changes of ${app.name} on "${instance.name}" were allowed after argocd-mcp started. Ask the user to restart it first.`);
    }
  }
}

export function parseChangeScope(raw: unknown, where: string): ChangeScope | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ToolError(`${where}: "changes" must be an object such as ${EXAMPLE}. Remove it to switch changes off.`);
  }
  const unknownFields = Object.keys(raw).filter((key) => !SCOPE_FIELDS.includes(key));
  if (unknownFields.length > 0) {
    throw new ToolError(`${where}: unknown field ${unknownFields.join(", ")} in "changes". Allowed: ${SCOPE_FIELDS.join(", ")}.`);
  }
  const { apps, projects } = raw as Record<string, unknown>;
  if (apps === undefined && projects === undefined) {
    throw new ToolError(`${where}: "changes" must list apps or projects, for example ${EXAMPLE}. Remove it to switch changes off.`);
  }
  return { apps: parseNames(apps, `${where}: "changes.apps"`), projects: parseNames(projects, `${where}: "changes.projects"`) };
}

function describeScope({ apps, projects }: ChangeScope): string {
  const parts = [
    apps.length > 0 ? `the apps ${apps.join(", ")}` : "",
    projects.length > 0 ? `all apps of the projects ${projects.join(", ")}` : "",
  ];
  return parts.filter(Boolean).join(" and ");
}

function parseNames(raw: unknown, where: string): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length === 0) throw new ToolError(`${where} must be a list with at least one name.`);
  for (const name of raw as unknown[]) {
    if (typeof name !== "string" || !RESOURCE_NAME.test(name)) {
      throw new ToolError(`${where} must hold exact names. Wildcards and aliases are not supported.`);
    }
  }
  return raw as string[];
}

function allows(scope: ChangeScope | undefined, { name, project }: { name: string; project: string }): boolean {
  return scope !== undefined && (scope.apps.includes(name) || scope.projects.includes(project));
}

/** The address is part of it, so that a known name cannot be pointed at another server. */
function toKey({ name, url }: InstanceConfig): string {
  return `${name.toLowerCase()} ${url}`;
}
