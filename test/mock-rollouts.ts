// Plays Argo Rollouts v1.8 for one Rollout. When it pauses, when it skips the pause and how long it keeps old pods
// follows rollout/bluegreen.go, rollout/canary.go and rollout/replicaset.go; the offered actions follow the
// discovery.lua of Argo CD v3.0.
import { node, parent, pod, replicaSet } from "./fixtures.ts";
import type { Json } from "./mock-http.ts";

interface CanaryStep {
  setWeight?: number;
  pause?: { duration?: string };
}

export interface RolloutSpec {
  replicas: number;
  strategy: {
    blueGreen?: { autoPromotionEnabled?: boolean; scaleDownDelaySeconds: number };
    canary?: { steps: CanaryStep[] };
  };
  template: { spec: { containers: { name: string; image: string }[] } };
}

interface RolloutStatus {
  observedGeneration: string;
  phase: string;
  message?: string;
  currentPodHash: string;
  stableRS: string;
  currentStepIndex?: number;
  abort?: boolean;
  pauseConditions?: { reason: string; startTime: string }[];
  blueGreen?: { activeSelector: string };
}

export interface RolloutManifest {
  apiVersion: string;
  kind: string;
  metadata: { name: string; namespace: string; uid?: string; generation?: number };
  spec: RolloutSpec;
  status?: RolloutStatus;
}

interface Version {
  image: string;
  pods: number;
  keptUntil: string | null;
}

const ABORT_SCALE_DOWN_SEC = 30;
const START_MS = 150;

export function later(ms: number, run: () => void): void {
  setTimeout(run, ms).unref();
}

/** Kubernetes writes times in whole seconds. */
export function timeIn(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString().replace(/\.\d+Z$/, "Z");
}

/** `registry.example.com/checkout:1.5.0` → `v150` */
function toHash({ template }: RolloutSpec): string {
  return `v${template.spec.containers[0].image.split(":").at(-1)?.replaceAll(".", "")}`;
}

export class MockRollout {
  readonly manifest: RolloutManifest & { status: RolloutStatus };
  private readonly versions = new Map<string, Version>();
  private readonly onChange: () => void;

  constructor({ apiVersion, kind, metadata, spec }: RolloutManifest, onChange: () => void) {
    const hash = toHash(spec);
    const { blueGreen, canary } = spec.strategy;
    this.onChange = onChange;
    this.manifest = {
      apiVersion,
      kind,
      metadata: { ...metadata, uid: `uid-rollout-${metadata.name}`, generation: 1 },
      spec,
      status: {
        observedGeneration: "1",
        phase: "Healthy",
        currentPodHash: hash,
        stableRS: hash,
        ...(blueGreen ? { blueGreen: { activeSelector: hash } } : { currentStepIndex: canary?.steps.length }),
      },
    };
    this.versions.set(hash, { image: spec.template.spec.containers[0].image, pods: spec.replicas, keptUntil: null });
  }

  get health(): Json {
    const { status, metadata } = this.manifest;
    if (Number(status.observedGeneration) < (metadata.generation ?? 0)) return { status: "Progressing", message: "Waiting for rollout spec update to be observed" };
    return { status: status.phase === "Paused" ? "Suspended" : status.phase, ...(status.message ? { message: status.message } : {}) };
  }

  get actions(): { name: string; disabled?: boolean }[] {
    const { currentPodHash, stableRS, abort = false, pauseConditions = [] } = this.manifest.status;
    const promoted = currentPodHash === stableRS;
    const isDisabled = { abort: promoted || abort, "promote-full": promoted, restart: false, resume: pauseConditions.length === 0, retry: promoted || !abort };
    return Object.entries(isDisabled).map(([name, disabled]) => ({ name, ...(disabled ? { disabled } : {}) }));
  }

  /** The Rollout with its ReplicaSets and pods, as in the resource tree. */
  get nodes(): Json[] {
    const { name } = this.manifest.metadata;
    const owner = parent("argoproj.io", "Rollout", name);
    const versions = [...this.versions].flatMap(([hash, { image, pods }]) => [
      node("apps", "v1", "ReplicaSet", `${name}-${hash}`, { parentRefs: [owner], health: { status: "Healthy" } }),
      ...Array.from({ length: pods }, (_, i) => pod(`${name}-${hash}-${i}`, `${name}-${hash}`, hash, image)),
    ]);
    return [node("argoproj.io", "v1alpha1", "Rollout", name, { health: this.health }), ...versions];
  }

  get manifests(): Record<string, Json> {
    const { name } = this.manifest.metadata;
    const replicaSets = [...this.versions].map(([hash, { image, keptUntil }]) => [
      `ReplicaSet/${name}-${hash}`,
      replicaSet(`${name}-${hash}`, image, keptUntil ? { "scale-down-deadline": keptUntil } : {}),
    ]);
    return { ...Object.fromEntries(replicaSets), [`Rollout/${name}`]: structuredClone(this.manifest) };
  }

  update(spec: RolloutSpec): void {
    const { manifest } = this;
    const isNewVersion = toHash(spec) !== manifest.status.currentPodHash;
    manifest.spec = structuredClone(spec);
    manifest.metadata.generation = (manifest.metadata.generation ?? 0) + 1;
    this.react(() => {
      manifest.status.observedGeneration = String(manifest.metadata.generation);
      if (isNewVersion) this.startVersion(toHash(spec));
    });
  }

  run(action: string): boolean {
    const { status, spec } = this.manifest;
    const offered = this.actions.some(({ name }) => name === action);
    if (action === "resume") {
      delete status.pauseConditions;
      this.react(() => this.goOn((status.currentStepIndex ?? 0) + 1));
    } else if (action === "promote-full") {
      this.react(() => this.promote());
    } else if (action === "abort") {
      status.abort = true;
      this.react(() => {
        delete status.pauseConditions;
        Object.assign(status, { phase: "Degraded", message: "RolloutAborted: Rollout aborted update to revision 2" });
        if (spec.strategy.canary) status.currentStepIndex = 0;
        this.retire(status.currentPodHash, ABORT_SCALE_DOWN_SEC);
      });
    } else if (action === "retry") {
      delete status.abort;
      this.react(() => this.startPods());
    }
    return offered;
  }

  private startVersion(hash: string): void {
    const { status, spec } = this.manifest;
    const previous = status.currentPodHash;
    status.currentPodHash = hash;
    delete status.abort;
    delete status.pauseConditions;
    if (previous !== status.stableRS) this.retire(previous, spec.strategy.blueGreen?.scaleDownDelaySeconds);
    if (hash === status.stableRS) return this.promote();
    if (!this.versions.has(hash)) this.versions.set(hash, { image: spec.template.spec.containers[0].image, pods: 0, keptUntil: null });
    this.startPods();
  }

  private startPods(): void {
    const { status, spec } = this.manifest;
    const version = this.getVersion(status.currentPodHash);
    const skipsPause = spec.strategy.blueGreen && version.pods > 0 && version.keptUntil !== null;
    Object.assign(version, { pods: spec.replicas, keptUntil: null });
    if (skipsPause) return this.promote();
    Object.assign(status, { phase: "Progressing", message: "more replicas need to be updated" });
    this.react(() => this.goOn(0));
  }

  /** Goes through the steps from this one until the next pause. */
  private goOn(from: number): void {
    const { status, spec } = this.manifest;
    const { blueGreen, canary } = spec.strategy;
    const steps = canary?.steps ?? (blueGreen?.autoPromotionEnabled === false ? [{ pause: {} }] : []);
    const pauseAt = steps.findIndex((step, i) => i >= from && step.pause);
    if (pauseAt < 0) return this.promote();
    if (canary) status.currentStepIndex = pauseAt;
    const reason = canary ? "CanaryPauseStep" : "BlueGreenPause";
    const pauseConditions = [{ reason, startTime: timeIn(0) }];
    Object.assign(status, { phase: "Paused", message: reason, pauseConditions });
    const seconds = Number.parseInt(steps[pauseAt].pause?.duration ?? "") * (steps[pauseAt].pause?.duration?.endsWith("m") ? 60 : 1);
    if (!seconds) return;
    later(seconds * 1000, () => {
      if (status.pauseConditions === pauseConditions) this.run("resume");
    });
  }

  private promote(): void {
    const { status, spec } = this.manifest;
    const previous = status.stableRS;
    const { currentPodHash } = status;
    delete status.pauseConditions;
    Object.assign(status, { phase: "Healthy", message: undefined, stableRS: currentPodHash });
    if (status.blueGreen) status.blueGreen.activeSelector = currentPodHash;
    if (spec.strategy.canary) status.currentStepIndex = spec.strategy.canary.steps.length;
    if (previous !== currentPodHash) this.retire(previous, spec.strategy.blueGreen?.scaleDownDelaySeconds);
  }

  /** BlueGreen keeps the pods for a while, a canary without traffic routing does not. */
  private retire(hash: string, seconds = 0): void {
    const isKept = this.manifest.spec.strategy.blueGreen !== undefined;
    Object.assign(this.getVersion(hash), isKept ? { keptUntil: timeIn(seconds) } : { pods: 0 });
  }

  private getVersion(hash: string): Version {
    const version = this.versions.get(hash);
    if (!version) throw new Error(`the mock knows no version ${hash}`);
    return version;
  }

  private react(change: () => void): void {
    later(START_MS, () => {
      change();
      this.onChange();
    });
    this.onChange();
  }
}
