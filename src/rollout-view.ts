import type { ArgocdClient } from "@/argocd-client.js";
import type { ResourceNode } from "@/argocd-model.js";
import { ToolError } from "@/errors.js";
import { formatTime } from "@/format.js";
import type { RolloutVersion, RolloutView } from "@/interfaces/rollout-view.js";
export type { RolloutVersion, RolloutView } from "@/interfaces/rollout-view.js";
import type { ToolContext } from "@/interfaces/tools.js";
import { describeResource, findResource } from "@/resource-lookup.js";
import { describePromotion, listImages, readRollout } from "@/rollout.js";
import type { PodTemplate, RawRollout, RolloutState } from "@/rollout.js";

// Argo Rollouts puts the time at which it stops the pods into this annotation of the ReplicaSet.
const KEPT_UNTIL = "scale-down-deadline";

/** Finds the one Rollout that is meant. The name is only needed when the app has several. */
export function selectRollout(nodes: ResourceNode[], app: string, name: string | undefined): ResourceNode {
  const rollouts = nodes.filter((node) => node.kind === "Rollout");
  if (rollouts.length === 0) throw new ToolError(`${app} has no Rollout.`);
  if (name) return findResource(rollouts, { name });
  if (rollouts.length === 1) return rollouts[0];
  throw new ToolError(`${app} has ${rollouts.length} Rollouts. Pass "name": ${rollouts.map((r) => r.name).join(", ")}.`);
}

export async function readRolloutView(
  rollout: ResourceNode,
  nodes: ResourceNode[],
  app: string,
  { client, signal }: Pick<ToolContext, "client" | "signal">
): Promise<RolloutView> {
  const state = readRollout((await client.getManifest(app, rollout, signal)) as RawRollout);
  const read = (hash: string): Promise<RolloutVersion> => readVersion(hash, rollout, nodes, app, client, signal);
  const [serving, newest, others] = await Promise.all([
    read(state.servingHash),
    state.newestHash === state.servingHash ? null : read(state.newestHash),
    Promise.all(findOthers(rollout, nodes, state).map(read)),
  ]);
  return { rollout, state, serving, newest, others };
}

/** Whether an update to this version finds its pods running, although they are about to be stopped. */
export function isKept({ pods }: RolloutVersion): boolean {
  return pods !== null && pods.total > 0 && pods.keptUntil !== null;
}

export function describeRolloutView({ rollout, state, serving, newest, others }: RolloutView): string[] {
  return [
    `${describeResource(rollout)}: ${state.strategy}, ${state.phase}${state.message ? ` (${state.message})` : ""}`,
    `promotion: ${describePromotion(state)}`,
    ...describeSteps(state),
    // During a canary update both versions serve users.
    `${state.strategy === "Canary" && newest ? "stable version" : "serving users"}: ${describeVersion(serving)}`,
    ...(newest ? [`newest version: ${describeVersion(newest)}`] : []),
    ...others.map((version) => `older version: ${describeVersion(version)}`),
  ];
}

function describeSteps({ steps, currentStep, promoted }: RolloutState): string[] {
  if (steps.length === 0) return [];
  const marked = steps.map((step, i) => (i === currentStep && !promoted ? `[now: ${step}]` : step));
  return [`steps (${Math.min(currentStep, steps.length)} of ${steps.length} done): ${marked.join(" → ")}`];
}

function describeVersion(version: RolloutVersion): string {
  const { hash, pods } = version;
  if (!hash) return "unknown";
  if (!pods) return `${hash}, its ReplicaSet no longer exists`;
  const running = pods.total === 0 ? "no pods" : `${pods.healthy} of ${pods.total} pods healthy`;
  const end = isKept(version) ? `, kept until ${formatTime(pods.keptUntil)}` : "";
  return [`${hash}, ${running}, created ${formatTime(pods.createdAt)}${end}`, ...pods.images].join("\n    ");
}

/** The hashes of the versions that neither serve users nor are the newest one, but have pods. */
function findOthers(rollout: ResourceNode, nodes: ResourceNode[], { servingHash, newestHash }: RolloutState): string[] {
  const withPods = new Set(nodes.filter((node) => node.kind === "Pod").flatMap((pod) => pod.parentUids));
  return nodes
    .filter((node) => node.kind === "ReplicaSet" && node.parentUids.includes(rollout.uid) && withPods.has(node.uid))
    .map((node) => node.name.slice(rollout.name.length + 1))
    .filter((hash) => hash !== servingHash && hash !== newestHash);
}

async function readVersion(
  hash: string,
  rollout: ResourceNode,
  nodes: ResourceNode[],
  app: string,
  client: ArgocdClient,
  signal: AbortSignal
): Promise<RolloutVersion> {
  const replicaSet = nodes.find(
    (node) => hash && node.kind === "ReplicaSet" && node.namespace === rollout.namespace && node.name === `${rollout.name}-${hash}`
  );
  if (!replicaSet) return { hash, pods: null };
  const pods = nodes.filter((node) => node.kind === "Pod" && node.parentUids.includes(replicaSet.uid));
  const { metadata, spec } = (await client.getManifest(app, replicaSet, signal)) as {
    metadata?: { annotations?: Record<string, string> };
    spec?: { template?: PodTemplate };
  };
  return {
    hash,
    pods: {
      healthy: pods.filter((pod) => pod.health?.status === "Healthy").length,
      total: pods.length,
      createdAt: replicaSet.createdAt,
      images: listImages(spec?.template),
      keptUntil: metadata?.annotations?.[KEPT_UNTIL] ?? null,
    },
  };
}
