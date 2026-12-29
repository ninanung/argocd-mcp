import { toHostName } from "@/app-hosts.js";
import type { ArgocdClient, ChangeRequest } from "@/argocd-client.js";
import type { InstanceContext } from "@/client-registry.js";
import { ApiError, errorMessage, ToolError } from "@/errors.js";
import { limitOutput } from "@/format.js";
import { suggestClosest } from "@/fuzzy-match.js";
import type { InstanceToolHandler, SharedToolHandler, ToolCallOutcome, ToolEnvironment, ToolResult } from "@/interfaces/tools.js";
import { ToolArgs } from "@/tool-args.js";
import { handleAbortRollout } from "@/tools/abort-rollout.js";
import { handleGetAppDiff } from "@/tools/get-app-diff.js";
import { handleGetAppHistory } from "@/tools/get-app-history.js";
import { handleGetApp } from "@/tools/get-app.js";
import { handleGetEvents } from "@/tools/get-events.js";
import { handleGetLogs } from "@/tools/get-logs.js";
import { handleGetResource } from "@/tools/get-resource.js";
import { handleGetRollout } from "@/tools/get-rollout.js";
import { handleListInstances } from "@/tools/list-instances.js";
import { handleListResources } from "@/tools/list-resources.js";
import { handleLogin } from "@/tools/login.js";
import { handlePromoteRollout } from "@/tools/promote-rollout.js";
import { handleRetryRollout } from "@/tools/retry-rollout.js";
import { handleRollbackApp } from "@/tools/rollback-app.js";
import { handleSearchApps } from "@/tools/search-apps.js";
import { handleSelfTest } from "@/tools/self-test.js";
import { handleSyncApp } from "@/tools/sync-app.js";
import { handleTerminateSync } from "@/tools/terminate-sync.js";
import { handleUseInstance } from "@/tools/use-instance.js";
import { handleWaitForApp } from "@/tools/wait-for-app.js";

const SHARED_TOOLS = new Map<string, SharedToolHandler>([
  ["list_instances", handleListInstances],
  ["use_instance", handleUseInstance],
]);

const INSTANCE_TOOLS = new Map<string, InstanceToolHandler>([
  ["login", handleLogin],
  ["self_test", handleSelfTest],
  ["search_apps", handleSearchApps],
  ["get_app", handleGetApp],
  ["get_app_diff", handleGetAppDiff],
  ["get_app_history", handleGetAppHistory],
  ["list_resources", handleListResources],
  ["get_resource", handleGetResource],
  ["get_rollout", handleGetRollout],
  ["get_events", handleGetEvents],
  ["get_logs", handleGetLogs],
  ["wait_for_app", handleWaitForApp],
  ["sync_app", handleSyncApp],
  ["promote_rollout", handlePromoteRollout],
  ["rollback_app", handleRollbackApp],
  ["abort_rollout", handleAbortRollout],
  ["retry_rollout", handleRetryRollout],
  ["terminate_sync", handleTerminateSync],
]);

export async function handleToolCall(
  tool: string,
  rawArgs: Record<string, unknown>,
  env: ToolEnvironment
): Promise<ToolCallOutcome> {
  const { registry, policy, signal, onChange } = env;
  const args = new ToolArgs(rawArgs);
  const header: string[] = [];
  let target: { instance: InstanceContext; app: string | null } | null = null;
  try {
    const notices = registry.refresh();
    const shared = SHARED_TOOLS.get(tool);
    if (shared) {
      header.push(...notices);
      return { result: withHeader(shared(args, env), header) };
    }
    const handler = INSTANCE_TOOLS.get(tool);
    if (!handler) throw new ToolError(`Unknown tool: ${tool}`);

    const instance = registry.resolve(args.string("instance"));
    header.push(`[instance: ${instance.name}]`, ...notices);
    const requested = args.string("app");
    const app = requested ? registry.resolveApp(requested) : null;
    if (app && app !== requested) header.push(`[alias: ${requested} → ${app}]`);
    target = { instance, app };

    const recordChange = (request: ChangeRequest): void => onChange(instance.name, request);
    const result = await handler(args, { registry, policy, instance, client: instance.client, app, signal, recordChange });
    return { result: withHeader(result, header), instance: instance.name };
  } catch (err) {
    const error = target ? await explainError(err, target.app, target.instance.client, signal) : errorMessage(err);
    const result: ToolResult = { content: [{ type: "text", text: [...header, `Error: ${error}`].join("\n") }], isError: true };
    return { result, instance: target?.instance.name, error };
  }
}

function withHeader(result: ToolResult, header: string[]): ToolResult {
  const body = result.content.map((part) => part.text).join("\n");
  return { ...result, content: [{ type: "text", text: [...header, limitOutput(body)].join("\n") }] };
}

/** Argo CD answers 403 also for a misspelled app and for one outside its own namespace. The app list tells these apart. */
async function explainError(err: unknown, app: string | null, client: ArgocdClient, signal: AbortSignal): Promise<string> {
  const message = errorMessage(err);
  if (!app || !(err instanceof ApiError) || (err.status !== 403 && err.status !== 404)) return message;
  try {
    const apps = await client.listApplications(signal);
    const namespaces = apps.filter(({ name }) => name === app).map(({ namespace }) => namespace);
    if (namespaces.length === 0) return describeUnknownApp(app, apps.map(({ name }) => name));
    const home = await client.getControllerNamespace(signal);
    if (home && !namespaces.includes(home)) {
      return `The app "${app}" is in the namespace ${namespaces.join(", ")}. argocd-mcp supports only apps in the namespace of Argo CD (${home}).`;
    }
    return `${message}. You can see the app "${app}", but Argo CD refused this request.`;
  } catch {
    return message;
  }
}

function describeUnknownApp(app: string, names: string[]): string {
  const similar = suggestClosest(app, names);
  const hints = [
    similar.length > 0 ? `Similar names: ${similar.join(", ")}.` : "",
    toHostName(app) ? "If it is an address, use search_apps to find the app that serves it." : "",
  ].filter(Boolean);
  const hint = hints.join(" ") || "Use search_apps to find the name.";
  return `"${app}" is not one of the ${names.length} apps you can see here. It does not exist on this instance, or your account has no access. ${hint}`;
}
