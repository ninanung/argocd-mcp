// Plays the application controller of Argo CD for one fake app: it carries out syncs and rollbacks and compares the app
// with Git. The order of the states, the texts and the short time in which the state from before an operation is still
// shown were observed on a local v3.0.
import { application } from "./fixtures.ts";
import type { AppFixture } from "./fixtures.ts";
import type { AppControl, Refusal, SyncRequest } from "./mock-app-changes.ts";
import type { Json } from "./mock-http.ts";
import { later, MockRollout, timeIn } from "./mock-rollouts.ts";
import type { RolloutManifest } from "./mock-rollouts.ts";

export type Manifest = Json & { apiVersion: string; kind: string; metadata: { name: string; namespace: string; annotations?: Record<string, string> } };

interface Operation {
  sync: { revision: string; prune?: boolean; syncStrategy?: Json; source?: Json };
  info?: Json[];
  initiatedBy?: Json;
}

interface OperationState {
  operation: Operation;
  phase: string;
  message: string;
  startedAt: string;
  finishedAt?: string;
  syncResult?: Json;
}

interface LiveApp {
  metadata: { name: string };
  spec: { source: Json & { targetRevision: string }; syncPolicy?: { automated?: Json } };
  operation?: Operation;
  status: Json & { history: (Json & { id: number; revision: string; source: Json })[]; operationState?: OperationState };
}

const HOOK = "argocd.argoproj.io/hook";
const BLOCKED = "Sync operation blocked by sync window";
const RUN_MS = 300;
const COMPARE_MS = 200;

export class MockController implements AppControl {
  readonly fixture: AppFixture;
  /** The newest commit of the branch. Argo CD sees it with the next comparison. */
  head: string;
  /** What the hook of a sync fails with. */
  hookFailure: string | null = null;
  hookMs = 0;
  windows: Json = { canSync: true };
  private readonly commits: Record<string, Manifest[]>;
  private readonly live = new Map<string, Manifest>();
  private readonly rollout: MockRollout;
  private readonly app: LiveApp;

  /** Starts with `deployed` in the cluster, compared with `head`. */
  constructor(name: string, commits: Record<string, Manifest[]>, { deployed, head }: { deployed: string; head: string }) {
    this.commits = commits;
    this.head = head;
    const app = application(name, "retail", {});
    this.app = app as unknown as LiveApp;
    const deployedAt = "2026-12-20T01:05:00Z";
    const initiatedBy = { username: "dana@example.com" };
    this.app.status.history = [{ id: 7, revision: deployed, deployedAt, deployStartedAt: deployedAt, initiatedBy, source: this.app.spec.source }];
    this.fixture = { app, nodes: [], managed: [], manifests: {}, actions: {}, containers: {}, logs: {}, rendered: commits, control: this };
    const manifests = commits[deployed].filter((manifest) => !isHook(manifest));
    this.rollout = new MockRollout(manifests.find(({ kind }) => kind === "Rollout") as unknown as RolloutManifest, () => {
      this.showCluster();
      later(COMPARE_MS, () => this.compare());
    });
    for (const manifest of manifests) this.live.set(toKey(manifest), manifest);
    this.showCluster();
    this.compare();
  }

  closeWindow(): void {
    this.windows = { canSync: false, activeWindows: [{ kind: "deny", schedule: "0 22 * * *", duration: "8h", manualSync: false }] };
  }

  openWindow(): void {
    this.windows = { canSync: true };
    const { operationState } = this.app.status;
    if (operationState?.phase === "Terminating") this.finish("Failed", "Operation terminated");
  }

  refresh(): void {
    this.compare();
  }

  sync({ revision, prune, infos }: SyncRequest): Refusal | null {
    const { source, syncPolicy } = this.app.spec;
    if (!this.windows.canSync) return { status: 403, code: 7, message: "cannot sync: blocked by sync window" };
    if (syncPolicy?.automated && revision && revision !== source.targetRevision) {
      return { status: 400, code: 9, message: `Cannot sync to ${revision}: auto-sync currently set to ${source.targetRevision}` };
    }
    return this.start({ sync: { revision: revision || this.head, ...(prune ? { prune } : {}) }, ...(infos ? { info: infos } : {}) });
  }

  rollback(id: number): Refusal | null {
    if (this.app.spec.syncPolicy?.automated) return { status: 400, code: 9, message: "rollback cannot be initiated when auto-sync is enabled" };
    const entry = this.app.status.history.find((deployment) => deployment.id === id);
    if (!entry) return { status: 400, code: 3, message: `application argocd/${this.app.metadata.name} does not have deployment with id ${id}` };
    return this.start({ sync: { revision: entry.revision, syncStrategy: { apply: {} }, source: entry.source } });
  }

  terminate(): Refusal | null {
    const { operation, status } = this.app;
    if (!operation || !status.operationState) return { status: 400, code: 3, message: "Unable to terminate operation. No operation is in progress" };
    status.operationState.phase = "Terminating";
    if (status.operationState.message !== BLOCKED) later(RUN_MS, () => this.finish("Failed", "Operation terminated"));
    return null;
  }

  runAction(name: string, action: string): Refusal | null {
    if (name === this.rollout.manifest.metadata.name && this.rollout.run(action)) return null;
    const message = `error getting Lua resource action: built-in script "argoproj.io/Rollout/actions/${action}" does not exist`;
    return { status: 500, code: 2, message };
  }

  private start(requested: Operation): Refusal | null {
    const { app } = this;
    if (app.operation) return { status: 400, code: 9, message: "another operation is already in progress" };
    const operation = { ...requested, initiatedBy: { username: "deployer" }, retry: {} };
    app.operation = operation;
    delete app.status.operationState;
    later(50, () => {
      const hasHook = this.getHooks(operation).length > 0;
      const message = this.windows.canSync ? (hasHook ? "waiting for completion of hook batch/Job/migrate" : "") : BLOCKED;
      app.status.operationState = { operation, phase: "Running", message, startedAt: timeIn(0) };
      if (message !== BLOCKED) later(RUN_MS + (hasHook ? this.hookMs : 0), () => this.apply(operation));
    });
    return null;
  }

  private getHooks({ sync }: Operation): Manifest[] {
    return sync.syncStrategy ? [] : this.commits[sync.revision].filter(isHook);
  }

  private apply(operation: Operation): void {
    if (this.app.status.operationState?.phase !== "Running") return;
    const { revision, prune } = operation.sync;
    const results = this.getHooks(operation).map(({ kind, metadata }) => ({
      group: "batch",
      kind,
      namespace: metadata.namespace,
      name: metadata.name,
      message: this.hookFailure ?? "Reached expected number of succeeded pods",
      hookType: "PreSync",
      hookPhase: this.hookFailure ? "Failed" : "Succeeded",
      syncPhase: "PreSync",
    }));
    if (results.length > 0 && this.hookFailure) return this.finish("Failed", "one or more synchronization tasks completed unsuccessfully", results);

    const wanted = new Map(this.commits[revision].filter((manifest) => !isHook(manifest)).map((manifest) => [toKey(manifest), manifest]));
    for (const [key, manifest] of wanted) {
      this.live.set(key, manifest);
      if (manifest.kind === "Rollout") this.rollout.update((manifest as unknown as RolloutManifest).spec);
    }
    if (prune) for (const key of this.live.keys()) if (!wanted.has(key)) this.live.delete(key);
    this.showCluster();
    this.finish("Succeeded", "successfully synced (all tasks run)", results);
  }

  private finish(phase: string, message: string, resources: Json[] = []): void {
    const { app } = this;
    const state = app.status.operationState;
    if (!state) return;
    const { sync, initiatedBy } = state.operation;
    const [finishedAt, source] = [timeIn(0), sync.source ?? app.spec.source];
    app.status.operationState = { ...state, phase, message, finishedAt, syncResult: { revision: sync.revision, source, resources } };
    delete app.operation;
    if (phase === "Succeeded") {
      const id = Math.max(...app.status.history.map((entry) => entry.id)) + 1;
      app.status.history.push({ id, revision: sync.revision, deployedAt: finishedAt, deployStartedAt: state.startedAt, initiatedBy, source });
    }
    later(COMPARE_MS, () => this.compare());
  }

  private showCluster(): void {
    this.fixture.nodes = this.rollout.nodes;
    this.fixture.manifests = this.rollout.manifests;
    this.fixture.actions = { [`Rollout/${this.rollout.manifest.metadata.name}`]: this.rollout.actions };
  }

  private compare(): void {
    const wanted = new Map(this.commits[this.head].filter((manifest) => !isHook(manifest)).map((manifest) => [toKey(manifest), manifest]));
    const compared = [...new Set([...this.live.keys(), ...wanted.keys()])].map((key) => {
      const [live, desired] = [JSON.stringify(this.live.get(key) ?? null), JSON.stringify(wanted.get(key) ?? null)];
      const { apiVersion, kind, metadata } = (this.live.get(key) ?? wanted.get(key)) as Manifest;
      const [version, group] = apiVersion.split("/").reverse();
      const identity = { ...(group ? { group } : {}), version, kind, namespace: metadata.namespace, name: metadata.name };
      const requiresPruning = wanted.has(key) ? {} : { requiresPruning: true };
      const health = kind === "Rollout" ? { health: this.rollout.health } : {};
      return { identity, live, desired, resource: { ...identity, status: live === desired ? "Synced" : "OutOfSync", ...requiresPruning, ...health } };
    });
    this.fixture.managed = compared.map(({ identity, live, desired }) => ({ ...identity, normalizedLiveState: live, predictedLiveState: desired }));
    Object.assign(this.app.status, {
      resources: compared.map(({ resource }) => resource),
      sync: { status: compared.every(({ live, desired }) => live === desired) ? "Synced" : "OutOfSync", revision: this.head },
      health: this.rollout.health,
      reconciledAt: timeIn(0),
    });
  }
}

function isHook({ metadata }: Manifest): boolean {
  return metadata.annotations?.[HOOK] !== undefined;
}

function toKey({ kind, metadata }: Manifest): string {
  return `${kind}/${metadata.name}`;
}
