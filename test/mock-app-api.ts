// The part of the Argo CD v3.0 API that needs a session. Copied from the real sources:
//  - unknown apps are answered with 403, and so are apps outside the namespace of Argo CD unless the request names it
//  - the app list returns only known field paths
//  - managed-resources filters by group, kind, name and namespace
//  - log read failures arrive as a 200 stream entry with an empty podName and a null timestamp
import type http from "node:http";
import { COMMITS } from "./fixtures.ts";
import type { AppFixture } from "./fixtures.ts";
import { handleChange } from "./mock-app-changes.ts";
import { sendJson } from "./mock-http.ts";
import type { Json } from "./mock-http.ts";

export const CONTROLLER_NAMESPACE = "argocd";

const LIST_FIELDS = new Set([
  "metadata.name", "metadata.namespace", "metadata.annotations", "metadata.labels", "metadata.creationTimestamp",
  "metadata.deletionTimestamp", "spec", "status.sync.status", "status.health", "status.summary",
  "status.operationState.startedAt", "status.operationState.finishedAt", "status.resources", "operation.sync",
  "status.operationState.phase", "status.operationState.operation.sync",
]);
const NOT_FOUND = { error: "Not Found", code: 5, message: "Not Found" };

export interface AppRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body: string;
}

export interface AppApiState {
  version: string;
  apps: Map<string, AppFixture>;
  /** Apps the account may not see. */
  denied: Set<string>;
  /** Apps whose logs the account may not read. */
  deniedLogs: Set<string>;
  /** Apps whose last comparison failed and whose cached state is gone. */
  uncompared: Set<string>;
  /** Pods that were replaced after the resource tree was read. */
  gonePods: Set<string>;
  /** Pods whose log connection breaks before the end marker. */
  brokenPods: Set<string>;
  /** Actions on applications that the account may not take, such as sync. */
  forbidden: Set<string>;
}

export function handleAppApi(state: AppApiState, res: http.ServerResponse, request: AppRequest): void {
  const { method, path, query } = request;
  const permission = path.match(/^\/api\/v1\/account\/can-i\/([^/]+)\/([^/]+)\//);
  if (permission) return sendJson(res, 200, { value: permission[1] === "applications" && state.forbidden.has(permission[2]) ? "no" : "yes" });
  if (path === "/api/v1/applications") {
    const fields = (query.get("fields") ?? "").split(",").filter(Boolean);
    const items = [...state.apps.entries()].filter(([name]) => !state.denied.has(name)).map(([, { app }]) => pickFields(app, fields));
    return sendJson(res, 200, { metadata: { resourceVersion: "1" }, items: items.length > 0 ? items : null });
  }
  const match = path.match(/^\/api\/v1\/applications\/([^/]+)(\/.*)?$/);
  if (!match) return sendJson(res, 404, NOT_FOUND);
  const name = decodeURIComponent(match[1]);
  const fixture = state.apps.get(name);
  if (!fixture || state.denied.has(name) || (fixture.app.metadata as { namespace: string }).namespace !== CONTROLLER_NAMESPACE) {
    return sendJson(res, 403, { error: "permission denied", code: 7, message: "permission denied" });
  }
  if (method !== "GET") return handleChange(state, res, fixture, match[2] ?? "", request);
  if (match[2] === "/logs") {
    if (state.deniedLogs.has(name)) return sendJson(res, 403, { error: "permission denied", code: 7, message: "permission denied: logs, get" });
    return sendLogs(state, res, fixture, query);
  }
  if (match[2] === "/managed-resources" && state.uncompared.has(name)) {
    const message = "error getting cached app managed resources: ComparisonError: failed to load the target state";
    return sendJson(res, 500, { error: message, code: 2, message });
  }
  sendAppPart(res, fixture, match[2] ?? "", query);
}

function sendAppPart(res: http.ServerResponse, fixture: AppFixture, part: string, query: URLSearchParams): void {
  const [kind, name] = [query.get("kind"), query.get(part === "/managed-resources" ? "name" : "resourceName")];
  if (part === "") {
    if (query.has("refresh")) fixture.control?.refresh();
    return sendJson(res, 200, fixture.app);
  }
  if (part === "/syncwindows") return sendJson(res, 200, fixture.control?.windows ?? { canSync: true });
  if (part === "/manifests") {
    const manifests = fixture.rendered?.[query.get("revision") ?? ""] ?? [];
    return sendJson(res, 200, { manifests: manifests.map((manifest) => JSON.stringify(manifest)) });
  }
  if (part === "/resource-tree") return sendJson(res, 200, fixture.nodes.length > 0 ? { nodes: fixture.nodes } : {});
  if (part === "/managed-resources") {
    const [group, namespace] = [query.get("group"), query.get("namespace")];
    const isMatch = (m: Json): boolean =>
      (!group || m.group === group) && (!kind || m.kind === kind) && (!name || m.name === name) && (!namespace || m.namespace === namespace);
    const items = fixture.managed.filter((m) => !m.hook && isMatch(m));
    return sendJson(res, 200, items.length > 0 ? { items } : {});
  }
  if (part === "/resource") {
    const manifest = fixture.manifests[`${kind}/${name}`];
    if (!manifest) return sendJson(res, 400, { error: `${kind} ${query.get("group")} ${name} not found as part of application`, code: 3, message: "not found" });
    return sendJson(res, 200, { manifest: JSON.stringify(manifest) });
  }
  if (part === "/resource/actions") {
    const actions = fixture.actions[`${kind}/${name}`];
    return sendJson(res, 200, actions ? { actions } : {});
  }
  if (part === "/events") return sendEvents(res, fixture, query);
  const revision = part.match(/^\/revisions\/([^/]+)\/metadata$/);
  if (!revision) return sendJson(res, 404, NOT_FOUND);
  const commit = COMMITS[revision[1]];
  if (!commit) return sendJson(res, 500, { error: "revision not found", code: 2, message: "revision not found" });
  sendJson(res, 200, commit);
}

function sendEvents(res: http.ServerResponse, fixture: AppFixture, query: URLSearchParams): void {
  const name = query.get("resourceName");
  if (!name) return sendJson(res, 200, { metadata: {}, items: null });
  const known = fixture.nodes.some((n) => n.name === name && n.uid === query.get("resourceUID") && n.namespace === query.get("resourceNamespace"));
  if (!known) return sendJson(res, 400, { error: `${name} not found as part of application`, code: 3, message: "not found" });
  const event = {
    type: "Warning",
    reason: "BackOff",
    message: "Back-off restarting failed container",
    count: 7,
    firstTimestamp: "2026-12-27T23:00:00Z",
    lastTimestamp: "2026-12-28T00:00:00Z",
    involvedObject: { kind: "Pod", name },
  };
  sendJson(res, 200, { metadata: {}, items: [event] });
}

function sendLogs(state: AppApiState, res: http.ServerResponse, fixture: AppFixture, query: URLSearchParams): void {
  const podName = query.get("podName");
  const pods = fixture.nodes
    .filter((n) => n.kind === "Pod" && (!podName || n.name === podName))
    .map((n) => n.name as string)
    .filter((name) => !state.gonePods.has(name));
  res.writeHead(200, { "Content-Type": "application/json" });
  if (pods.length === 0) return void res.end();
  const inverse = query.get("filter")?.startsWith("!") ?? false;
  const filter = query.get("filter")?.slice(inverse ? 1 : 0).toLowerCase();
  const write = (entry: Json): void => void res.write(`${JSON.stringify({ result: entry })}\n`);
  for (const entry of pods.flatMap((name) => readPodLog(fixture, name, query))) {
    if (filter && String(entry.content).toLowerCase().includes(filter) === inverse) continue;
    write(entry);
  }
  if (pods.some((name) => state.brokenPods.has(name))) return void res.end();
  const now = new Date().toISOString();
  write({ content: "", timeStamp: now, last: true, timeStampStr: now, podName: "" });
  res.end();
}

function readPodLog(fixture: AppFixture, podName: string, query: URLSearchParams): Json[] {
  const fail = (content: string): Json[] => [{ content, timeStamp: null, last: false, timeStampStr: "0001-01-01T00:00:00Z", podName: "" }];
  const containers = fixture.containers[podName] ?? ["app"];
  const container = query.get("container");
  if (containers.length > 1 && !container) {
    return fail(`a container name must be specified for pod ${podName}, choose one of: [${containers.join(" ")}]`);
  }
  if (container && !containers.includes(container)) return fail(`container ${container} is not valid for pod ${podName}`);
  const lines = fixture.logs[podName] ?? [];
  const tail = Number(query.get("tailLines") ?? 0);
  return (tail > 0 ? lines.slice(-tail) : lines).map(({ line, ts }) => ({ content: line, timeStamp: ts, last: false, timeStampStr: ts, podName }));
}

function pickFields(app: Json, fields: string[]): Json {
  if (fields.length === 0) return app;
  const picked: Json = {};
  for (const field of fields) {
    const path = field.replace(/^items\./, "").split(".");
    if (!LIST_FIELDS.has(path.join("."))) continue;
    let value: unknown = app;
    for (const key of path) value = (value as Json | undefined)?.[key];
    if (value === undefined) continue;
    let target = picked;
    for (const key of path.slice(0, -1)) target = (target[key] ??= {}) as Json;
    target[path[path.length - 1]] = value;
  }
  return picked;
}
