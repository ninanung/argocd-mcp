// A fake app that can be changed. Git holds version 1.4.0 at SHA_OLD and 1.5.0 at SHA_NEW, where one ConfigMap is gone.
import { SHA_NEW, SHA_OLD } from "./fixtures.ts";
import { MockController } from "./mock-controller.ts";
import type { Manifest } from "./mock-controller.ts";
import type { RolloutSpec } from "./mock-rollouts.ts";

export const BLUE_GREEN: RolloutSpec["strategy"] = { blueGreen: { autoPromotionEnabled: false, scaleDownDelaySeconds: 600 } };
export const CANARY: RolloutSpec["strategy"] = {
  canary: { steps: [{ setWeight: 25 }, { pause: {} }, { setWeight: 50 }, { pause: { duration: "10m" } }] },
};
/** Holds the same as SHA_NEW, like a commit that is about another app. */
export const SHA_SAME = "c".repeat(40);
export const SHA_NEXT = "d".repeat(40);

export function createShop(name: string, strategy: RolloutSpec["strategy"]): MockController {
  const migrate = manifest("batch/v1", "Job", "migrate", {});
  migrate.metadata.annotations = { "argocd.argoproj.io/hook": "PreSync" };
  const version = (tag: string, timeout: string): Manifest[] => [
    manifest("argoproj.io/v1alpha1", "Rollout", name, { spec: createSpec(name, strategy, tag) }),
    manifest("v1", "ConfigMap", "shop-config", { data: { TIMEOUT: timeout } }),
    migrate,
  ];
  const commits = {
    [SHA_OLD]: [...version("1.4.0", "10"), manifest("v1", "ConfigMap", "old-config", { data: { A: "1" } })],
    [SHA_NEW]: version("1.5.0", "20"),
    [SHA_SAME]: version("1.5.0", "20"),
    [SHA_NEXT]: version("1.6.0", "20"),
  };
  return new MockController(name, commits, { deployed: SHA_OLD, head: SHA_NEW });
}

function manifest(apiVersion: string, kind: string, name: string, content: Record<string, unknown>): Manifest {
  return { apiVersion, kind, metadata: { name, namespace: "web" }, ...content };
}

function createSpec(name: string, strategy: RolloutSpec["strategy"], tag: string): RolloutSpec {
  return { replicas: 2, strategy, template: { spec: { containers: [{ name: "app", image: `registry.example.com/${name}:${tag}` }] } } };
}
