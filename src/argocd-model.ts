import type {
  Application,
  AppSource,
  Health,
  HistoryEntry,
  ManagedResource,
  OperationState,
  ResourceEvent,
  ResourceNode,
  SyncedResource,
} from "@/interfaces/argocd-model.js";
export type {
  Application,
  AppResource,
  AppSource,
  CommitInfo,
  DesiredResource,
  Health,
  HistoryEntry,
  ManagedResource,
  OperationState,
  ResourceAction,
  ResourceEvent,
  ResourceNode,
  SyncedResource,
  SyncWindows,
} from "@/interfaces/argocd-model.js";
import type {
  RawApplication,
  RawEvent,
  RawHealth,
  RawHistory,
  RawInitiator,
  RawManagedResource,
  RawNode,
  RawOperation,
  RawOperationState,
  RawSource,
  RawSyncedResource,
} from "@/interfaces/argocd-raw.js";

/** Name of the entry that marks an operation as started by argocd-mcp. */
export const OPERATION_MARKER = "argocd-mcp";

export function toApplication(raw: RawApplication): Application {
  const { spec = {}, status = {} } = raw;
  const automated = spec.syncPolicy?.automated;
  const sources = toSources(spec.sources, spec.source);
  return {
    uid: raw.metadata?.uid ?? "",
    name: raw.metadata?.name ?? "",
    namespace: raw.metadata?.namespace ?? "argocd",
    project: spec.project ?? "default",
    sources,
    destination: spec.destination?.name ?? spec.destination?.server ?? "unknown cluster",
    destinationNamespace: spec.destination?.namespace ?? "",
    // `enabled` exists from v3.1 on; before that the presence of `automated` alone turned it on.
    autoSync:
      automated && automated.enabled !== false
        ? { prune: automated.prune ?? false, selfHeal: automated.selfHeal ?? false }
        : null,
    syncOptions: spec.syncPolicy?.syncOptions ?? [],
    deleting: raw.metadata?.deletionTimestamp !== undefined,
    sync: { status: status.sync?.status ?? "Unknown", revisions: toRevisions(status.sync?.revisions, status.sync?.revision) },
    health: toHealth(status.health) ?? { status: "Unknown", message: "" },
    urls: status.summary?.externalURLs ?? [],
    images: status.summary?.images ?? [],
    comparedAt: status.reconciledAt ?? null,
    conditions: (status.conditions ?? []).map((c) => ({ type: c.type ?? "", message: c.message ?? "" })),
    resources: (status.resources ?? []).map((r) => ({
      ...toIdentity(r),
      version: r.version ?? "",
      sync: r.status ?? "",
      health: toHealth(r.health),
      // Argo CD marks a hook like this, too, because it is not one of the resources that a sync compares.
      requiresPruning: r.requiresPruning === true && !r.hook,
      hook: r.hook ?? false,
    })),
    history: (status.history ?? []).map((entry) => toHistoryEntry(entry, sources)),
    operation: toOperation(status.operationState, raw.operation),
    busy: raw.operation !== undefined,
  };
}

export function toResourceNode(raw: RawNode): ResourceNode {
  return {
    ...toIdentity(raw),
    version: raw.version ?? "",
    uid: raw.uid ?? "",
    parentUids: (raw.parentRefs ?? []).map((ref) => ref.uid ?? ""),
    images: raw.images ?? [],
    health: toHealth(raw.health),
    info: Object.fromEntries((raw.info ?? []).map((item) => readInfo(item.name ?? "", item.value ?? "")).filter(([, value]) => value)),
    labels: raw.networkingInfo?.labels ?? {},
    createdAt: raw.createdAt ?? null,
  };
}

/** Argo CD 3.2 and later sends pod requests in thousandths and without a unit: millicores and millibytes. */
function readInfo(name: string, value: string): [string, string] {
  const amount = Number(value);
  if (name === "cpu") return ["CPU request", amount > 0 ? `${amount}m` : ""];
  if (name === "memory") return ["memory request", amount > 0 ? `${Math.round(amount / 1000 / 2 ** 20)}Mi` : ""];
  return [name, value];
}

export function toManagedResource(raw: RawManagedResource): ManagedResource {
  return {
    ...toIdentity(raw),
    live: parseState(raw.normalizedLiveState),
    desired: parseState(raw.predictedLiveState),
  };
}

export function toResourceEvent(raw: RawEvent): ResourceEvent {
  return {
    type: raw.type ?? "Normal",
    reason: raw.reason ?? "",
    message: raw.message ?? "",
    count: raw.count ?? 1,
    lastSeen: raw.lastTimestamp ?? raw.eventTime ?? raw.firstTimestamp ?? null,
  };
}

function toOperation(state: RawOperationState | undefined, requested: RawOperation | undefined): OperationState | null {
  const operation = state?.operation ?? requested;
  if (!state && !operation) return null;
  const deployed = toRevisions(state?.syncResult?.revisions, state?.syncResult?.revision);
  return {
    phase: state?.phase ?? "Pending",
    message: state?.message ?? "",
    startedAt: state?.startedAt ?? null,
    finishedAt: state?.finishedAt ?? null,
    initiatedBy: toInitiator(operation?.initiatedBy),
    revisions: deployed.length > 0 ? deployed : toRevisions(operation?.sync?.revisions, operation?.sync?.revision),
    dryRun: operation?.sync?.dryRun ?? false,
    partial: (operation?.sync?.resources?.length ?? 0) > 0,
    marker: operation?.info?.find((item) => item.name === OPERATION_MARKER)?.value ?? null,
    results: (state?.syncResult?.resources ?? []).map(toSyncedResource),
  };
}

function toSyncedResource(raw: RawSyncedResource): SyncedResource {
  const { kind, namespace, name } = toIdentity(raw);
  return {
    kind,
    namespace,
    name,
    status: raw.status ?? "",
    message: raw.message ?? "",
    hookType: raw.hookType ?? "",
    hookPhase: raw.hookPhase ?? "",
  };
}

function toIdentity(raw: { group?: string; kind?: string; namespace?: string; name?: string }) {
  return { group: raw.group ?? "", kind: raw.kind ?? "", namespace: raw.namespace ?? "", name: raw.name ?? "" };
}

function toHistoryEntry(raw: RawHistory, currentSources: AppSource[]): HistoryEntry {
  const sources = toSources(raw.sources, raw.source);
  return {
    id: raw.id ?? 0,
    revisions: toRevisions(raw.revisions, raw.revision),
    sources: sources.length > 0 ? sources : currentSources,
    deployedAt: raw.deployedAt ?? null,
    initiatedBy: toInitiator(raw.initiatedBy),
  };
}

function toSources(sources: RawSource[] | null | undefined, source: RawSource | undefined): AppSource[] {
  const found = sources?.length ? sources : source ? [source] : [];
  return found.map((s) => ({
    repoUrl: s.repoURL ?? "",
    path: s.path ?? "",
    chart: s.chart ?? "",
    targetRevision: s.targetRevision ?? "HEAD",
    settings: JSON.stringify({ ...s, targetRevision: undefined }),
  }));
}

function toRevisions(revisions: string[] | null | undefined, revision: string | undefined): string[] {
  if (revisions?.length) return revisions;
  return revision ? [revision] : [];
}

function toHealth(raw: RawHealth | undefined): Health | null {
  return raw?.status ? { status: raw.status, message: raw.message ?? "" } : null;
}

function toInitiator(raw: RawInitiator | undefined): string | null {
  return raw?.automated ? "auto-sync" : raw?.username || null;
}

function parseState(state: string | undefined): unknown {
  return state ? (JSON.parse(state) as unknown) : null;
}
