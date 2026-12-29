import type { ArgocdClient } from "@/argocd-client.js";
import type { ResourceNode } from "@/argocd-model.js";
import { ApiError } from "@/errors.js";
import type { ContainerChoice, PodManifest } from "@/interfaces/pod-containers.js";
export type { ContainerChoice } from "@/interfaces/pod-containers.js";

const DEFAULT_CONTAINER = "kubectl.kubernetes.io/default-container";
const SIDECARS = [
  "istio-proxy",
  "linkerd-proxy",
  "envoy",
  "datadog-agent",
  "vault-agent",
  "fluent-bit",
  "filebeat",
  "cloud-sql-proxy",
  "otel-collector",
];

/** Picks the application container. Pods of one owner share the answer. */
export async function chooseContainers(
  client: ArgocdClient,
  app: string,
  pods: ResourceNode[],
  signal: AbortSignal
): Promise<Map<string, ContainerChoice>> {
  const byOwner = new Map<string, Promise<ContainerChoice>>();
  const choices = pods.map(async (pod): Promise<[string, ContainerChoice]> => {
    const owner = pod.parentUids[0] ?? pod.uid;
    if (!byOwner.has(owner)) byOwner.set(owner, chooseContainer(client, app, pod, signal));
    return [pod.uid, (await byOwner.get(owner)) ?? { name: undefined, others: [] }];
  });
  return new Map(await Promise.all(choices));
}

async function chooseContainer(client: ArgocdClient, app: string, pod: ResourceNode, signal: AbortSignal): Promise<ContainerChoice> {
  let manifest: PodManifest;
  try {
    manifest = (await client.getManifest(app, pod, signal)) as PodManifest;
  } catch (err) {
    // The pod may have been replaced since the tree was read; the log request reports that better.
    if (err instanceof ApiError) return { name: undefined, others: [] };
    throw err;
  }
  const names = (manifest.spec?.containers ?? []).map((container) => container.name ?? "");
  // Istio fills this annotation with the first container, so only another one shows that somebody chose it.
  const annotated = manifest.metadata?.annotations?.[DEFAULT_CONTAINER];
  const name =
    names.slice(1).find((n) => n === annotated) ??
    findNamedAfterWorkload(names, pod.name) ??
    names.find((n) => !SIDECARS.includes(n)) ??
    names[0];
  return { name, others: names.filter((n) => n !== name) };
}

/** A pod name starts with the name of its workload, and the main container often has that name too. */
function findNamedAfterWorkload(names: string[], podName: string): string | undefined {
  return names.filter((name) => podName.startsWith(`${name}-`)).sort((a, b) => b.length - a.length)[0];
}
