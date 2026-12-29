import { apiUrl, appPath, resourceQuery } from "@/api-paths.js";
import { toApplication, toManagedResource, toResourceEvent, toResourceNode } from "@/argocd-model.js";
import type {
  Application,
  CommitInfo,
  DesiredResource,
  ManagedResource,
  ResourceAction,
  ResourceEvent,
  ResourceNode,
  SyncWindows,
} from "@/argocd-model.js";
import { toDesiredResource } from "@/desired-resource.js";
import { ApiError, AuthError, ToolError } from "@/errors.js";
import { ensureOk, fetchJson, readJson, send, toApiError } from "@/http.js";
import type { ChangeRequest, LogQuery, PodLogs, RequestOptions, ResourceRef } from "@/interfaces/argocd-client.js";
export type { ChangeRequest, LogLine, LogQuery, PodLogs, ResourceRef } from "@/interfaces/argocd-client.js";
import type { RawApplication, RawEvent, RawManagedResource, RawNode, RawSyncWindow } from "@/interfaces/argocd-raw.js";
import type { AuthProvider } from "@/interfaces/auth.js";
import { readPodLogs } from "@/log-stream.js";
import { fetchUserInfo } from "@/user-info.js";
import type { UserInfo } from "@/user-info.js";

const LOG_TIMEOUT_MS = 60_000;
/** Rendering manifests and comparing an app take longer than reading what is stored. */
const COMPARE_TIMEOUT_MS = 60_000;
// The server knows only these paths; it drops any other one without an error.
const LIST_FIELDS = ["metadata.name", "metadata.namespace", "spec", "status.sync.status", "status.health", "status.summary"];

export class ArgocdClient {
  readonly baseUrl: string;
  readonly auth: AuthProvider;

  constructor(baseUrl: string, auth: AuthProvider) {
    this.baseUrl = baseUrl;
    this.auth = auth;
  }

  async getVersion(signal?: AbortSignal): Promise<string> {
    const { Version } = (await fetchJson(`${this.baseUrl}/api/version`, { signal })) as { Version?: string };
    if (!Version) throw new ToolError(`${this.baseUrl} answered, but not like an Argo CD server.`);
    return Version;
  }

  /** Signs in when needed, so this also proves that the credentials work. */
  async whoAmI(signal?: AbortSignal): Promise<UserInfo> {
    const token = await this.auth.getToken({ signal });
    const user = await fetchUserInfo(this.baseUrl, token, signal);
    if (user) return user;
    const renewed = await fetchUserInfo(this.baseUrl, await this.auth.renew(token, { signal }), signal);
    if (!renewed) throw new AuthError("Argo CD refused a session that was just created. Try again, or check the server.");
    return renewed;
  }

  /** Argo CD looks for an app here unless the request names another namespace. */
  async getControllerNamespace(signal?: AbortSignal): Promise<string | null> {
    const { controllerNamespace } = await this.get<{ controllerNamespace?: string }>("/settings", { signal });
    return controllerNamespace ?? null;
  }

  async canI(resource: string, action: string, object: string, signal?: AbortSignal): Promise<boolean> {
    const { value } = await this.get<{ value?: string }>(`/account/can-i/${resource}/${action}/${object}`, { signal });
    return value === "yes";
  }

  /** `resources` stay empty unless asked for: they make the answer several times as large. */
  async listApplications(signal?: AbortSignal, withResources = false): Promise<Application[]> {
    const paths = withResources ? [...LIST_FIELDS, "status.resources"] : LIST_FIELDS;
    const fields = paths.map((path) => `items.${path}`).join(",");
    const { items } = await this.get<{ items?: RawApplication[] | null }>("/applications", { query: { fields }, signal });
    return (items ?? []).map(toApplication);
  }

  async getApplication(app: string, signal?: AbortSignal): Promise<Application> {
    return toApplication(await this.get<RawApplication>(appPath(app), { signal }));
  }

  /** Lets Argo CD compare the app with the newest commit first. With auto-sync this can start a deployment. */
  async refreshApplication(app: string, signal?: AbortSignal): Promise<Application> {
    const options = { query: { refresh: "normal" }, timeoutMs: COMPARE_TIMEOUT_MS, signal };
    return toApplication(await this.get<RawApplication>(appPath(app), options));
  }

  /** What Git describes at these revisions, one per source. Argo CD hides the values of Secrets. */
  async getDesiredResources(app: string, revisions: string[], signal?: AbortSignal): Promise<DesiredResource[]> {
    const query = revisions.length > 1 ? { revisions, sourcePositions: revisions.map((_, i) => i + 1) } : { revision: revisions[0] };
    const { manifests } = await this.get<{ manifests?: string[] | null }>(appPath(app, "manifests"), {
      query,
      timeoutMs: COMPARE_TIMEOUT_MS,
      signal,
    });
    return (manifests ?? []).map(toDesiredResource);
  }

  async getSyncWindows(app: string, signal?: AbortSignal): Promise<SyncWindows> {
    const windows = await this.get<{ canSync?: boolean; activeWindows?: RawSyncWindow[] | null }>(appPath(app, "syncwindows"), { signal });
    return {
      canSync: windows.canSync === true,
      active: (windows.activeWindows ?? []).map((w) => `${w.kind ?? "unknown"} from ${w.schedule ?? "?"} for ${w.duration ?? "?"}`),
    };
  }

  /**
   * The only way to change something. The request is sent again only when Argo CD did not accept the session, and the
   * signal stops it only before it is sent: after that, Argo CD may carry it out whether anyone waits or not.
   */
  async sendChange({ path, ...request }: ChangeRequest, signal?: AbortSignal): Promise<void> {
    const response = await this.request(path, { ...request, signal });
    await response.body?.cancel();
  }

  async getResourceTree(app: string, signal?: AbortSignal): Promise<ResourceNode[]> {
    const { nodes } = await this.get<{ nodes?: RawNode[] | null }>(appPath(app, "resource-tree"), { signal });
    return (nodes ?? []).map(toResourceNode);
  }

  async getManagedResources(app: string, signal?: AbortSignal, only: { group?: string; kind?: string } = {}): Promise<ManagedResource[]> {
    const { items } = await this.get<{ items?: RawManagedResource[] | null }>(appPath(app, "managed-resources"), { query: only, signal });
    return (items ?? []).map(toManagedResource);
  }

  async getManifest(app: string, ref: ResourceRef, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const { manifest } = await this.get<{ manifest?: string }>(appPath(app, "resource"), { query: resourceQuery(ref), signal });
    if (!manifest) throw new ToolError(`Argo CD sent no manifest for ${ref.kind} ${ref.name}.`);
    return JSON.parse(manifest) as Record<string, unknown>;
  }

  async getActions(app: string, ref: ResourceRef, signal?: AbortSignal): Promise<ResourceAction[]> {
    const { actions } = await this.get<{ actions?: Partial<ResourceAction>[] | null }>(appPath(app, "resource/actions"), {
      query: resourceQuery(ref),
      signal,
    });
    return (actions ?? []).map((a) => ({ name: a.name ?? "", disabled: a.disabled ?? false }));
  }

  /** Events of one resource, or of the Application itself when none is given. */
  async getEvents(app: string, node: ResourceNode | null, signal?: AbortSignal): Promise<ResourceEvent[]> {
    const query = node ? { resourceNamespace: node.namespace, resourceName: node.name, resourceUID: node.uid } : {};
    const { items } = await this.get<{ items?: RawEvent[] | null }>(appPath(app, "events"), { query, signal });
    return (items ?? []).map(toResourceEvent);
  }

  async getCommit(app: string, revision: string, source: { index: number; historyId?: number }, signal?: AbortSignal): Promise<CommitInfo> {
    const path = appPath(app, `revisions/${encodeURIComponent(revision)}/metadata`);
    const query = { sourceIndex: source.index, versionId: source.historyId };
    const commit = await this.get<Partial<CommitInfo>>(path, { query, signal });
    return { author: commit.author ?? "", date: commit.date ?? "", message: commit.message ?? "" };
  }

  async getPodLogs(app: string, query: LogQuery, keep: number, signal?: AbortSignal): Promise<PodLogs> {
    const path = appPath(app, "logs");
    const response = await this.request(path, { query: { ...query, follow: false }, timeoutMs: LOG_TIMEOUT_MS, signal });
    return readPodLogs(response, apiUrl(this.baseUrl, path), keep, signal);
  }

  /** Address of the app in the Argo CD web UI. */
  webUrl(app: Application): string {
    return `${this.baseUrl}/applications/${app.namespace}/${app.name}`;
  }

  private async get<T>(path: string, options: RequestOptions): Promise<T> {
    return (await readJson(await this.request(path, options), apiUrl(this.baseUrl, path))) as T;
  }

  private async request(path: string, { method = "GET", query, body, timeoutMs, signal }: RequestOptions): Promise<Response> {
    const url = apiUrl(this.baseUrl, path, query);
    // The server refuses a change without this header, even when the request has no body.
    const headers: Record<string, string> = method === "GET" ? {} : { "Content-Type": "application/json" };
    const attempt = async (token: string): Promise<Response> => {
      signal?.throwIfAborted();
      return send(url, {
        method,
        headers: { ...headers, Authorization: `Bearer ${token}` },
        body: body === undefined ? undefined : JSON.stringify(body),
        timeoutMs,
        signal: method === "GET" ? signal : undefined,
      });
    };

    const token = await this.auth.getToken({ signal });
    const response = await attempt(token);
    if (response.status !== 401) return ensureOk(response, url);

    const { message } = await toApiError(response, url);
    // A destination cluster that refuses Argo CD also ends up as 401; a new session would not help there.
    if (await fetchUserInfo(this.baseUrl, token, signal)) {
      throw new ApiError(401, `${message}. Your Argo CD session is valid; the destination cluster refused the request.`);
    }
    return ensureOk(await attempt(await this.auth.renew(token, { signal })), url);
  }
}
