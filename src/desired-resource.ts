import type { DesiredResource } from "@/interfaces/argocd-model.js";

// Only these Helm hooks run in a sync, the first two before it and the others after it.
const HELM_HOOKS: Record<string, string> = {
  "pre-install": "PreSync",
  "pre-upgrade": "PreSync",
  "post-install": "PostSync",
  "post-upgrade": "PostSync",
};

/** Reads a manifest the way Argo CD rendered it from Git. */
export function toDesiredResource(text: string): DesiredResource {
  const manifest = JSON.parse(text) as Record<string, unknown>;
  const { apiVersion = "", kind = "" } = manifest as { apiVersion?: string; kind?: string };
  const metadata = (manifest.metadata ?? {}) as {
    name?: string;
    generateName?: string;
    namespace?: string;
    annotations?: Record<string, string>;
  };
  return {
    group: apiVersion.includes("/") ? apiVersion.split("/")[0] : "",
    kind,
    namespace: metadata.namespace ?? "",
    name: metadata.name ?? metadata.generateName ?? "",
    manifest,
    hookTypes: readHookTypes(metadata.annotations ?? {}),
  };
}

/** The same rules as Argo CD: its own annotation wins over the one of Helm. */
function readHookTypes(annotations: Record<string, string>): string[] {
  const own = splitList(annotations["argocd.argoproj.io/hook"]);
  if (own.length > 0) return own;
  const helm = annotations["helm.sh/hook"];
  // Helm marks custom resource definitions like hooks, but they are applied like any other resource.
  if (helm === "crd-install") return [];
  return [...new Set(splitList(helm).map((type) => HELM_HOOKS[type] ?? type))];
}

function splitList(value = ""): string[] {
  return value.split(",").map((part) => part.trim()).filter(Boolean);
}
