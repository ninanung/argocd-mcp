import type { ArgocdClient } from "@/argocd-client.js";
import { formatDuration, textResult } from "@/format.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import type { ToolArgs } from "@/tool-args.js";

const MAX_GROUPS = 20;
const APP_PERMISSIONS = [
  { label: "read app", resource: "applications", action: "get" },
  { label: "read logs", resource: "logs", action: "get" },
  { label: "sync", resource: "applications", action: "sync" },
];

export async function handleSelfTest(_args: ToolArgs, { client, app, signal, instance, policy }: ToolContext): Promise<ToolResult> {
  const started = Date.now();
  const version = await client.getVersion(signal);
  const latency = Date.now() - started;
  const user = await client.whoAmI(signal);
  const apps = await client.listApplications(signal);
  const groups = user.groups.slice(0, MAX_GROUPS).join(", ") || "none";
  return textResult([
    `server: ${client.baseUrl}, Argo CD ${version}, answered in ${latency < 1000 ? `${latency}ms` : formatDuration(latency / 1000)}`,
    `user: ${user.username}`,
    `groups: ${groups}${user.groups.length > MAX_GROUPS ? ` and ${user.groups.length - MAX_GROUPS} more` : ""}`,
    `sign-in: ${client.auth.describe()}`,
    `apps you can see: ${apps.length}`,
    `changes by argocd-mcp: ${policy.describe(instance.config)}`,
    ...(app ? await describePermissions(client, app, signal) : []),
  ]);
}

async function describePermissions(client: ArgocdClient, app: string, signal: AbortSignal): Promise<string[]> {
  const { project } = await client.getApplication(app, signal);
  const lines = await Promise.all(
    APP_PERMISSIONS.map(async ({ label, resource, action }) => {
      const allowed = await client.canI(resource, action, `${project}/${app}`, signal);
      return `  ${label}: ${allowed ? "allowed" : "not allowed"}`;
    })
  );
  return [
    `permissions on ${app}:`,
    ...lines,
    "  promote and other Rollout actions: unknown; Argo CD tells only when an action runs",
  ];
}
