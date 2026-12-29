export interface Health {
  status: string;
  message: string;
}

export interface AppSource {
  repoUrl: string;
  path: string;
  chart: string;
  targetRevision: string;
  /** Everything but the revision, only for comparing. It may hold secret values, so it is never shown. */
  settings: string;
}

export interface AppResource {
  group: string;
  version: string;
  kind: string;
  namespace: string;
  name: string;
  /** Synced or OutOfSync; empty for resources that a controller created. */
  sync: string;
  health: Health | null;
  /** It is no longer in Git. */
  requiresPruning: boolean;
  hook: boolean;
}

export interface HistoryEntry {
  id: number;
  /** One per source, in the order of the sources. */
  revisions: string[];
  sources: AppSource[];
  deployedAt: string | null;
  /** Null when Argo CD did not record it. */
  initiatedBy: string | null;
}

export interface SyncedResource {
  kind: string;
  namespace: string;
  name: string;
  /** Synced, SyncFailed, Pruned or PruneSkipped; empty for a hook. */
  status: string;
  message: string;
  /** PreSync, Sync, PostSync or SyncFail; empty for anything but a hook. */
  hookType: string;
  hookPhase: string;
}

export interface OperationState {
  /** `Pending` until Argo CD starts with it. */
  phase: string;
  message: string;
  startedAt: string | null;
  finishedAt: string | null;
  initiatedBy: string | null;
  /** What it deploys, one per source. */
  revisions: string[];
  dryRun: boolean;
  /** Only for some resources of the app. Argo CD does not add such a sync to the history. */
  partial: boolean;
  /** Written by argocd-mcp into each sync that it starts. */
  marker: string | null;
  results: SyncedResource[];
}

export interface Application {
  uid: string;
  name: string;
  namespace: string;
  project: string;
  sources: AppSource[];
  destination: string;
  destinationNamespace: string;
  autoSync: { prune: boolean; selfHeal: boolean } | null;
  syncOptions: string[];
  deleting: boolean;
  sync: { status: string; revisions: string[] };
  health: Health;
  urls: string[];
  images: string[];
  comparedAt: string | null;
  conditions: { type: string; message: string }[];
  resources: AppResource[];
  /** Oldest first. */
  history: HistoryEntry[];
  /** The operation that runs now, otherwise the last one. */
  operation: OperationState | null;
  /** An operation was requested or runs. Not known for apps from the list. */
  busy: boolean;
}

export interface ResourceNode {
  group: string;
  version: string;
  kind: string;
  namespace: string;
  name: string;
  uid: string;
  parentUids: string[];
  images: string[];
  health: Health | null;
  info: Record<string, string>;
  labels: Record<string, string>;
  createdAt: string | null;
}

export interface ManagedResource {
  group: string;
  kind: string;
  namespace: string;
  name: string;
  /** Null when the resource does not exist in the cluster yet. */
  live: unknown;
  /** Null when Git no longer has the resource. */
  desired: unknown;
}

/** A resource as Git describes it. */
export interface DesiredResource {
  group: string;
  kind: string;
  namespace: string;
  name: string;
  manifest: Record<string, unknown>;
  /** When it runs as a hook, e.g. PreSync. Empty for a normal resource. */
  hookTypes: string[];
}

export interface SyncWindows {
  /** Whether a sync by hand is possible now. */
  canSync: boolean;
  active: string[];
}

export interface ResourceEvent {
  type: string;
  reason: string;
  message: string;
  count: number;
  lastSeen: string | null;
}

export interface CommitInfo {
  author: string;
  date: string;
  message: string;
}

export interface ResourceAction {
  name: string;
  disabled: boolean;
}
