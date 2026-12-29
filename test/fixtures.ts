// Fake Argo CD data. Shapes follow the v3.0 API; every name and host is made up.

import type { AppControl } from "./mock-app-changes.ts";

type Json = Record<string, unknown>;

export interface AppFixture {
  app: Json;
  nodes: Json[];
  managed: Json[];
  manifests: Record<string, Json>;
  actions: Record<string, { name: string; disabled?: boolean }[]>;
  containers: Record<string, string[]>;
  logs: Record<string, { ts: string; line: string }[]>;
  /** What Git holds at a commit, hooks included. */
  rendered?: Record<string, Json[]>;
  /** Carries out changes. Without it the app can only be read. */
  control?: AppControl;
}

const REPO = "https://git.example.com/gitops/apps.git";
export const SHA_OLD = "a".repeat(40);
export const SHA_NEW = "b".repeat(40);

export const COMMITS: Record<string, Json> = {
  [SHA_OLD]: { author: "Dana Dev <dana@example.com>", date: "2026-12-20T01:00:00Z", message: "Release 1.4.0" },
  [SHA_NEW]: { author: "Sam Dev <sam@example.com>", date: "2026-12-27T01:00:00Z", message: "Release 1.5.0\n\nLonger body" },
};

export function node(group: string, version: string, kind: string, name: string, extra: Json = {}): Json {
  return {
    ...(group ? { group } : {}),
    version,
    kind,
    namespace: "web",
    name,
    uid: `uid-${kind.toLowerCase()}-${name}`,
    resourceVersion: "1",
    createdAt: "2026-12-27T01:05:00Z",
    ...extra,
  };
}

export function parent(group: string, kind: string, name: string): Json {
  return { ...(group ? { group } : {}), kind, namespace: "web", name, uid: `uid-${kind.toLowerCase()}-${name}` };
}

export function pod(name: string, rs: string, hash: string, image: string, health = "Healthy"): Json {
  return node("", "v1", "Pod", name, {
    parentRefs: [parent("apps", "ReplicaSet", rs)],
    images: [image],
    health: { status: health },
    networkingInfo: { labels: { app: rs.split("-")[0], "rollouts-pod-template-hash": hash } },
    info: [
      { name: "Status Reason", value: health === "Healthy" ? "Running" : "CrashLoopBackOff" },
      { name: "Containers", value: health === "Healthy" ? "1/1" : "0/1" },
    ],
  });
}

export function replicaSet(name: string, image: string, annotations: Record<string, string> = {}): Json {
  return { apiVersion: "apps/v1", kind: "ReplicaSet", metadata: { name, annotations }, spec: { template: { spec: { containers: [{ name: "app", image }] } } } };
}

function podManifest(name: string, containers: string[], annotations?: Json): Json {
  return { apiVersion: "v1", kind: "Pod", metadata: { name, ...(annotations ? { annotations } : {}) }, spec: { containers: containers.map((c) => ({ name: c })) } };
}

const PAUSED_ROLLOUT_ACTIONS = [
  { name: "abort" },
  { name: "promote-full" },
  { name: "restart" },
  { name: "resume" },
  { name: "retry", disabled: true },
];

export function application(name: string, project: string, options: Json): Json {
  const { spec = {}, status = {} } = options as { spec?: Json; status?: Json };
  return {
    metadata: { name, namespace: "argocd", uid: `uid-app-${name}`, resourceVersion: "100", creationTimestamp: "2026-01-01T00:00:00Z" },
    spec: {
      project,
      source: { repoURL: REPO, path: `apps/${name}`, targetRevision: "main", helm: { valueFiles: ["values.yaml"], values: "password: should-not-be-shown" } },
      destination: { server: "https://kubernetes.default.svc", namespace: "web" },
      ...spec,
    },
    status: {
      reconciledAt: "2026-12-28T00:00:00Z",
      sourceType: "Helm",
      ...status,
    },
  };
}

export function history(entries: [number, string, string, Json][]): Json[] {
  return entries.map(([id, revision, deployedAt, initiatedBy]) => ({
    id,
    revision,
    deployedAt,
    deployStartedAt: deployedAt,
    initiatedBy,
    source: { repoURL: REPO, targetRevision: "main" },
  }));
}

function storefront(): AppFixture {
  const stable = "registry.example.com/storefront:1.4.0";
  const next = "registry.example.com/storefront:1.5.0";
  const rollout: Json = {
    apiVersion: "argoproj.io/v1alpha1",
    kind: "Rollout",
    metadata: { name: "storefront", namespace: "web", resourceVersion: "55", managedFields: [{ manager: "argocd" }] },
    spec: {
      replicas: 2,
      strategy: { blueGreen: { activeService: "storefront", previewService: "storefront-preview", autoPromotionEnabled: false, scaleDownDelaySeconds: 600 } },
      template: { spec: { containers: [{ name: "app", image: next }] } },
    },
    status: {
      phase: "Paused",
      message: "BlueGreenPause",
      currentPodHash: "newhash",
      stableRS: "oldhash",
      controllerPause: true,
      pauseConditions: [{ reason: "BlueGreenPause", startTime: "2026-12-27T01:06:00Z" }],
      blueGreen: { activeSelector: "oldhash", previewSelector: "newhash" },
      replicas: 4,
      updatedReplicas: 2,
      readyReplicas: 2,
      availableReplicas: 2,
    },
  };
  return {
    app: application("storefront", "retail", {
      spec: { syncPolicy: { automated: { prune: true, selfHeal: true } } },
      status: {
        sync: { status: "Synced", revision: SHA_NEW },
        health: { status: "Suspended", lastTransitionTime: "2026-12-27T01:06:00Z" },
        summary: { externalURLs: ["https://shop.example.com/"], images: [stable, next] },
        resources: [
          { version: "v1", kind: "Service", namespace: "web", name: "storefront", status: "Synced" },
          { group: "argoproj.io", version: "v1alpha1", kind: "Rollout", namespace: "web", name: "storefront", status: "Synced" },
        ],
        history: history([
          [10, SHA_OLD, "2026-12-20T01:05:00Z", { username: "dana@example.com" }],
          [11, SHA_NEW, "2026-12-27T01:05:00Z", { automated: true }],
        ]),
        operationState: {
          phase: "Succeeded",
          message: "successfully synced (all tasks run)",
          startedAt: "2026-12-27T01:05:00Z",
          finishedAt: "2026-12-27T01:05:10Z",
          operation: { initiatedBy: { automated: true }, sync: { revision: SHA_NEW } },
          syncResult: { revision: SHA_NEW, source: { repoURL: REPO } },
        },
      },
    }),
    nodes: [
      node("", "v1", "Service", "storefront", { health: { status: "Healthy" } }),
      node("argoproj.io", "v1alpha1", "Rollout", "storefront", { health: { status: "Suspended", message: "BlueGreenPause" } }),
      node("apps", "v1", "ReplicaSet", "storefront-oldhash", { parentRefs: [parent("argoproj.io", "Rollout", "storefront")], info: [{ name: "Revision", value: "Rev:10" }], health: { status: "Healthy" } }),
      node("apps", "v1", "ReplicaSet", "storefront-newhash", { parentRefs: [parent("argoproj.io", "Rollout", "storefront")], info: [{ name: "Revision", value: "Rev:11" }], health: { status: "Healthy" } }),
      pod("storefront-oldhash-1", "storefront-oldhash", "oldhash", stable),
      pod("storefront-oldhash-2", "storefront-oldhash", "oldhash", stable),
      pod("storefront-newhash-1", "storefront-newhash", "newhash", next),
      pod("storefront-newhash-2", "storefront-newhash", "newhash", next),
    ],
    managed: [
      { group: "argoproj.io", kind: "Rollout", namespace: "web", name: "storefront", normalizedLiveState: JSON.stringify(rollout), predictedLiveState: JSON.stringify(rollout), targetState: "{}", liveState: "{}" },
    ],
    manifests: {
      "Rollout/storefront": rollout,
      "ReplicaSet/storefront-oldhash": replicaSet("storefront-oldhash", stable),
      "ReplicaSet/storefront-newhash": replicaSet("storefront-newhash", next),
      ...Object.fromEntries(
        ["storefront-oldhash-1", "storefront-oldhash-2", "storefront-newhash-1", "storefront-newhash-2"].map((name) => [
          `Pod/${name}`,
          podManifest(name, ["app"]),
        ])
      ),
      "Service/storefront": { apiVersion: "v1", kind: "Service", metadata: { name: "storefront" }, spec: { ports: [{ port: 80 }] } },
    },
    actions: { "Rollout/storefront": PAUSED_ROLLOUT_ACTIONS },
    containers: {},
    logs: Object.fromEntries(
      ["storefront-oldhash-1", "storefront-oldhash-2", "storefront-newhash-1", "storefront-newhash-2"].map((name, i) => [
        name,
        Array.from({ length: 300 }, (_, n) => ({
          ts: new Date(Date.UTC(2026, 11, 28, 0, 0, n, i)).toISOString(),
          line: n === 5 ? `ERROR payment failed on ${name}` : `request ${n} handled by ${name}`,
        })),
      ])
    ),
  };
}

function helpForum(): AppFixture {
  const live = { apiVersion: "v1", kind: "ConfigMap", metadata: { name: "forum-config", namespace: "web" }, data: { FEATURE_X: "off", REMOVED: "1" } };
  const target = { apiVersion: "v1", kind: "ConfigMap", metadata: { name: "forum-config", namespace: "web" }, data: { FEATURE_X: "on", ADDED: "2" } };
  const rollout: Json = {
    apiVersion: "argoproj.io/v1alpha1",
    kind: "Rollout",
    metadata: { name: "help-forum", namespace: "web", resourceVersion: "77" },
    spec: {
      replicas: 4,
      strategy: { canary: { steps: [{ setWeight: 25 }, { pause: {} }, { setWeight: 50 }, { pause: { duration: "10m" } }] } },
      template: { spec: { containers: [{ name: "app", image: "registry.example.com/forum:2.1.0" }] } },
    },
    status: {
      phase: "Paused",
      message: "CanaryPauseStep",
      currentPodHash: "canaryhash",
      stableRS: "stablehash",
      currentStepIndex: 1,
      controllerPause: true,
      pauseConditions: [{ reason: "CanaryPauseStep", startTime: "2026-12-27T02:00:00Z" }],
      replicas: 4,
      updatedReplicas: 1,
      readyReplicas: 4,
      availableReplicas: 4,
    },
  };
  return {
    app: application("help-forum", "retail", {
      status: {
        sync: { status: "OutOfSync", revision: SHA_NEW },
        health: { status: "Suspended" },
        summary: { externalURLs: ["https://forum.example.com/login"], images: ["registry.example.com/forum:2.0.0", "registry.example.com/forum:2.1.0"] },
        resources: [
          { version: "v1", kind: "ConfigMap", namespace: "web", name: "forum-config", status: "OutOfSync" },
          { group: "argoproj.io", version: "v1alpha1", kind: "Rollout", namespace: "web", name: "help-forum", status: "Synced" },
        ],
        history: history([[3, SHA_OLD, "2026-12-20T02:00:00Z", { username: "dana@example.com" }]]),
      },
    }),
    nodes: [
      node("", "v1", "ConfigMap", "forum-config"),
      node("argoproj.io", "v1alpha1", "Rollout", "help-forum", { health: { status: "Suspended", message: "CanaryPauseStep" } }),
      node("apps", "v1", "ReplicaSet", "help-forum-stablehash", { parentRefs: [parent("argoproj.io", "Rollout", "help-forum")] }),
      node("apps", "v1", "ReplicaSet", "help-forum-canaryhash", { parentRefs: [parent("argoproj.io", "Rollout", "help-forum")] }),
      pod("help-forum-stablehash-1", "help-forum-stablehash", "stablehash", "registry.example.com/forum:2.0.0"),
      pod("help-forum-canaryhash-1", "help-forum-canaryhash", "canaryhash", "registry.example.com/forum:2.1.0"),
    ],
    managed: [
      { kind: "ConfigMap", namespace: "web", name: "forum-config", normalizedLiveState: JSON.stringify(live), predictedLiveState: JSON.stringify(target), targetState: JSON.stringify(target), liveState: JSON.stringify(live), modified: true },
      { kind: "Secret", namespace: "web", name: "new-secret", normalizedLiveState: "null", predictedLiveState: JSON.stringify({ kind: "Secret", metadata: { name: "new-secret" }, data: { key: "++++++++" } }), targetState: "{}", liveState: "null", modified: true },
      { group: "batch", kind: "Job", namespace: "web", name: "migrate", hook: true, normalizedLiveState: "null", predictedLiveState: "{}", targetState: "{}", liveState: "null" },
    ],
    manifests: {
      "Rollout/help-forum": rollout,
      "ReplicaSet/help-forum-stablehash": replicaSet("help-forum-stablehash", "registry.example.com/forum:2.0.0"),
      "ReplicaSet/help-forum-canaryhash": replicaSet("help-forum-canaryhash", "registry.example.com/forum:2.1.0"),
    },
    actions: { "Rollout/help-forum": PAUSED_ROLLOUT_ACTIONS },
    containers: {},
    logs: {},
  };
}

function batchWorker(): AppFixture {
  const image = "registry.example.com/worker:9";
  return {
    app: application("batch-worker", "jobs", {
      status: {
        sync: { status: "Synced", revision: SHA_OLD },
        health: { status: "Degraded" },
        summary: { images: [image] },
        conditions: [{ type: "OrphanedResourceWarning", message: "Application has 1 orphaned resources", lastTransitionTime: "2026-12-27T00:00:00Z" }],
        resources: [{ group: "apps", version: "v1", kind: "Deployment", namespace: "web", name: "batch-worker", status: "Synced" }],
      },
    }),
    nodes: [
      node("apps", "v1", "Deployment", "batch-worker", { health: { status: "Degraded", message: "Deployment exceeded its progress deadline" } }),
      node("apps", "v1", "ReplicaSet", "batch-worker-abc", { parentRefs: [parent("apps", "Deployment", "batch-worker")] }),
      pod("batch-worker-abc-1", "batch-worker-abc", "abc", image, "Degraded"),
    ],
    managed: [],
    manifests: { "Pod/batch-worker-abc-1": podManifest("batch-worker-abc-1", ["istio-proxy", "worker"]) },
    actions: {},
    containers: { "batch-worker-abc-1": ["istio-proxy", "worker"] },
    logs: { "batch-worker-abc-1": [{ ts: "2026-12-28T00:00:01.000Z", line: "worker started" }] },
  };
}

function emptyApp(): AppFixture {
  return {
    app: application("empty-app", "default", { status: { sync: { status: "Unknown" }, health: { status: "Missing" }, summary: {} } }),
    nodes: [],
    managed: [],
    manifests: {},
    actions: {},
    containers: {},
    logs: {},
  };
}

function multiSource(): AppFixture {
  return {
    app: application("multi-source", "jobs", {
      spec: {
        source: undefined,
        sources: [
          { repoURL: "https://charts.example.com", chart: "redis", targetRevision: "18.0.0" },
          { repoURL: REPO, path: "values", targetRevision: "main", ref: "values" },
        ],
      },
      status: {
        sync: { status: "Synced", revisions: ["18.0.0", SHA_NEW] },
        health: { status: "Healthy" },
        summary: { images: ["docker.io/library/redis:7"] },
        history: [{ id: 1, revisions: ["18.0.0", SHA_NEW], deployedAt: "2026-12-01T00:00:00Z", initiatedBy: {}, sources: [] }],
      },
    }),
    nodes: [node("apps", "v1", "StatefulSet", "redis", { health: { status: "Healthy" } })],
    managed: [],
    manifests: {},
    actions: {},
    containers: {},
    logs: {},
  };
}

/** An app that gets its traffic through one Istio route. */
export function istioApp(name: string, hosts: string[]): AppFixture {
  const route = { group: "networking.istio.io", kind: "VirtualService", namespace: "web", name };
  const manifest = JSON.stringify({ apiVersion: "networking.istio.io/v1", kind: "VirtualService", metadata: { name, namespace: "web" }, spec: { hosts } });
  return {
    app: application(name, "retail", {
      status: {
        sync: { status: "Synced", revision: SHA_NEW },
        health: { status: "Healthy" },
        summary: { images: ["docker.io/istio/proxyv2:1.24.0", `registry.example.com/${name}:1`] },
        resources: [{ ...route, version: "v1", status: "Synced" }],
      },
    }),
    nodes: [node(route.group, "v1", route.kind, name)],
    managed: [{ ...route, normalizedLiveState: manifest, predictedLiveState: manifest, targetState: manifest, liveState: manifest }],
    manifests: {},
    actions: {},
    containers: {},
    logs: {},
  };
}

export function createFixtures(): Map<string, AppFixture> {
  return new Map([storefront(), helpForum(), batchWorker(), emptyApp(), multiSource()].map((f) => [(f.app.metadata as Json).name as string, f]));
}
