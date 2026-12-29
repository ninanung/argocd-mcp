/** Parts of the Argo CD API replies that are read. The server leaves out empty fields. */
export interface RawSource {
  repoURL?: string;
  path?: string;
  chart?: string;
  targetRevision?: string;
}

export interface RawHealth {
  status?: string;
  message?: string;
}

export interface RawInitiator {
  username?: string;
  automated?: boolean;
}

export interface RawApplication {
  metadata?: { name?: string; namespace?: string; uid?: string; deletionTimestamp?: string };
  spec?: {
    project?: string;
    source?: RawSource;
    sources?: RawSource[] | null;
    destination?: { server?: string; name?: string; namespace?: string };
    syncPolicy?: {
      automated?: { prune?: boolean; selfHeal?: boolean; enabled?: boolean } | null;
      syncOptions?: string[] | null;
    } | null;
  };
  status?: {
    sync?: { status?: string; revision?: string; revisions?: string[] | null };
    health?: RawHealth;
    summary?: { externalURLs?: string[] | null; images?: string[] | null };
    reconciledAt?: string;
    conditions?: { type?: string; message?: string }[] | null;
    resources?: RawAppResource[] | null;
    history?: RawHistory[] | null;
    operationState?: RawOperationState;
  };
  operation?: RawOperation;
}

export interface RawAppResource {
  group?: string;
  version?: string;
  kind?: string;
  namespace?: string;
  name?: string;
  status?: string;
  health?: RawHealth;
  requiresPruning?: boolean;
  hook?: boolean;
}

export interface RawHistory {
  id?: number;
  revision?: string;
  revisions?: string[] | null;
  deployedAt?: string;
  initiatedBy?: RawInitiator;
  source?: RawSource;
  sources?: RawSource[] | null;
}

export interface RawOperationState {
  phase?: string;
  message?: string;
  startedAt?: string;
  finishedAt?: string;
  operation?: RawOperation;
  syncResult?: { revision?: string; revisions?: string[] | null; resources?: RawSyncedResource[] | null };
}

export interface RawOperation {
  initiatedBy?: RawInitiator;
  info?: { name?: string; value?: string }[] | null;
  sync?: { revision?: string; revisions?: string[] | null; dryRun?: boolean; resources?: unknown[] | null };
}

export interface RawSyncedResource {
  group?: string;
  kind?: string;
  namespace?: string;
  name?: string;
  status?: string;
  message?: string;
  hookType?: string;
  hookPhase?: string;
}

export interface RawNode {
  group?: string;
  version?: string;
  kind?: string;
  namespace?: string;
  name?: string;
  uid?: string;
  parentRefs?: { uid?: string }[] | null;
  images?: string[] | null;
  health?: RawHealth;
  info?: { name?: string; value?: string }[] | null;
  networkingInfo?: { labels?: Record<string, string> };
  createdAt?: string;
}

export interface RawManagedResource {
  group?: string;
  kind?: string;
  namespace?: string;
  name?: string;
  normalizedLiveState?: string;
  predictedLiveState?: string;
}

export interface RawSyncWindow {
  kind?: string;
  schedule?: string;
  duration?: string;
}

export interface RawEvent {
  type?: string;
  reason?: string;
  message?: string;
  count?: number;
  firstTimestamp?: string | null;
  lastTimestamp?: string | null;
  eventTime?: string | null;
}

export interface RawLogLine {
  result?: { content?: string; timeStampStr?: string; podName?: string; last?: boolean };
  error?: { message?: string };
}
