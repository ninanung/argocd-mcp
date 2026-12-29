import { APP, defineTool } from "@/define-tool.js";
import type { ToolDefinition } from "@/interfaces/tools.js";

const LOCAL_CHANGE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true };

const INSTANCE = {
  type: "string",
  description: "Argo CD instance for this call only (see list_instances). Default: the active instance.",
};
const NAMESPACE = { type: "string", description: "Only needed when several resources share the name." };
const GROUP = { type: "string", description: "API group, e.g. argoproj.io. Only needed when several resources share the name." };
const SYNC_STATUS = { type: "string", enum: ["Synced", "OutOfSync", "Unknown"] };
const HEALTH_STATUS = { type: "string", enum: ["Healthy", "Progressing", "Suspended", "Degraded", "Missing", "Unknown"] };

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  defineTool("list_instances", "List the registered Argo CD instances, which one is active, how each one signs in and what may be changed on it."),
  defineTool(
    "use_instance",
    "Change the active Argo CD instance of this session.",
    { name: { type: "string", description: "Instance name from list_instances." } },
    ["name"],
    LOCAL_CHANGE
  ),
  defineTool(
    "login",
    "Sign in to an Argo CD instance. Other tools sign in on their own when needed, so use this only when a tool asks for it or the user wants to switch accounts. With SSO it opens a page in the user's browser and waits up to 2 minutes.",
    { instance: INSTANCE, force: { type: "boolean", description: "Open the sign-in page even if a session is valid, e.g. to switch accounts." } },
    [],
    LOCAL_CHANGE
  ),
  defineTool(
    "self_test",
    "Check the connection, server version, signed-in user, remaining session time and number of visible apps. Pass app to also check permissions on it.",
    { instance: INSTANCE, app: APP }
  ),
  defineTool(
    "search_apps",
    "Find apps by name, alias, image, address, project, namespace or Git path. Every word of the query has to match. Without a query it lists all visible apps.",
    {
      instance: INSTANCE,
      query: { type: "string", description: "Words, a domain or a full address, e.g. `storefront` or `https://shop.example.com/cart`. The domains of Istio routes are searched too." },
      project: { type: "string", description: "Exact project name." },
      sync_status: SYNC_STATUS,
      health_status: { ...HEALTH_STATUS, description: "Suspended usually means that a Rollout waits for a promotion." },
      limit: { type: "number", description: "Default 50, at most 500." },
    }
  ),
  defineTool(
    "get_app",
    "Show one app: health, sync status, deployed revision, images, addresses, auto-sync, last operation and warnings.",
    { instance: INSTANCE, app: APP },
    ["app"]
  ),
  defineTool(
    "get_app_diff",
    "Show what differs between the cluster and Git, field by field (live value → value in Git). This is what a sync would change. It uses Argo CD's last comparison and does not trigger a new one.",
    {
      instance: INSTANCE,
      app: APP,
      kind: { type: "string", description: "Only this kind, e.g. Deployment." },
      name: { type: "string", description: "Only the resource with this exact name." },
    },
    ["app"]
  ),
  defineTool(
    "get_app_history",
    "List past deployments of an app with their history id, commit and author, and who started them if Argo CD recorded it.",
    { instance: INSTANCE, app: APP, limit: { type: "number", description: "Default 10." } },
    ["app"]
  ),
  defineTool(
    "list_resources",
    "List the resources of an app with health and sync status, including pods and ReplicaSets.",
    {
      instance: INSTANCE,
      app: APP,
      kind: { type: "string", description: "Only this kind, e.g. Pod." },
      name: { type: "string", description: "Part of the resource name." },
      sync_status: SYNC_STATUS,
      health_status: HEALTH_STATUS,
      limit: { type: "number", description: "Default 200, at most 1000." },
    },
    ["app"]
  ),
  defineTool(
    "get_resource",
    "Show the live manifest of one resource. Argo CD hides Secret values; other values, such as environment variables, are shown as they are.",
    {
      instance: INSTANCE,
      app: APP,
      kind: { type: "string", description: "e.g. Service." },
      name: { type: "string", description: "Exact resource name." },
      namespace: NAMESPACE,
      group: GROUP,
    },
    ["app", "kind", "name"]
  ),
  defineTool(
    "get_rollout",
    "Show Argo Rollouts progress: whether a promotion is waiting and since when, canary steps, and the images of the version that serves users and of the newest one.",
    { instance: INSTANCE, app: APP, name: { type: "string", description: "Rollout name, when the app has several." } },
    ["app"]
  ),
  defineTool(
    "wait_for_app",
    "Wait until an app comes to rest after a sync, promotion or rollback: healthy, degraded, or waiting for a promotion. Then show how the last operation ended and which resources are not healthy.",
    {
      instance: INSTANCE,
      app: APP,
      timeout: { type: "number", description: "Seconds to wait at most. Default 50, at most 600. Some MCP clients give up on a call after 60 seconds." },
    },
    ["app"]
  ),
  defineTool(
    "get_events",
    "List Kubernetes events. Without kind and name they are the events of the Application object only, which do not include pod problems; for those, pass the pod or ReplicaSet.",
    {
      instance: INSTANCE,
      app: APP,
      kind: { type: "string", description: "e.g. Pod." },
      name: { type: "string", description: "Exact resource name." },
      namespace: NAMESPACE,
      group: GROUP,
      limit: { type: "number", description: "Default 50." },
    },
    ["app"]
  ),
  defineTool(
    "get_logs",
    "Read pod logs of an app, merged by time. The application container is chosen automatically when a pod has sidecars.",
    {
      instance: INSTANCE,
      app: APP,
      pod: { type: "string", description: "Pod name or part of it, e.g. a ReplicaSet hash. Default: all pods, at most the newest 20." },
      container: { type: "string", description: "Container name. Default: the application container." },
      since: { type: "string", description: "Time range such as 30m, 2h or 1d. Default: 1h with filter, otherwise no limit." },
      tail: { type: "number", description: "How many of the newest lines to show in total. Default 200, at most 2000." },
      filter: { type: "string", description: "Only lines that contain this text, ignoring case. Start with ! for lines that do not contain it." },
      previous: { type: "boolean", description: "Read the container that ran before the last restart, e.g. after a crash." },
    },
    ["app"]
  ),
];
