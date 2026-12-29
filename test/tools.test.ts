import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { istioApp } from "./fixtures.ts";
import { McpSession, TestHome } from "./harness.ts";
import type { ToolText } from "./harness.ts";
import { MockArgocd } from "./mock-argocd.ts";

const server = new MockArgocd();
const home = new TestHome();
const session = new McpSession(home);

before(async () => {
  await server.start();
  home.writeInstances({
    default: "dev",
    instances: [
      { name: "dev", url: server.baseUrl, token: "static-api-key" },
      { name: "prod", url: server.baseUrl, token: "static-api-key" },
    ],
    aliases: { 쇼핑몰: "storefront", "www.example.com": "storefront" },
  });
  await session.start();
});

after(async () => {
  await session.stop();
  await server.stop();
  home.cleanup();
});

async function ok(tool: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = await session.call(tool, args);
  assert.equal(result.isError, false, result.text);
  return result.text;
}

async function failed(tool: string, args: Record<string, unknown>): Promise<string> {
  const result: ToolText = await session.call(tool, args);
  assert.equal(result.isError, true, result.text);
  return result.text;
}

test("every listed tool has a handler and says whether it only reads", async () => {
  const tools = await session.tools();
  assert.equal(tools.length, 14);
  for (const tool of tools) {
    const { text } = await session.call(tool.name, { app: "empty-app", name: "dev", kind: "Pod" });
    assert.doesNotMatch(text, /Unknown tool/);
    assert.equal(tool.annotations?.readOnlyHint, !["login", "use_instance"].includes(tool.name), tool.name);
  }
  assert.match(await failed("no_such_tool", {}), /Unknown tool: no_such_tool/);
});

test("instances: the active one is used unless a call names another", async () => {
  assert.match(await ok("list_instances"), /- dev \[active, default\].*\n.*token, no expiry date/);
  assert.match(await ok("search_apps", { instance: "PROD" }), /^\[instance: prod\]/);
  assert.match(await ok("use_instance", { name: "prod" }), /Active instance: dev → prod/);
  assert.match(await ok("search_apps"), /^\[instance: prod\]/);
  await ok("use_instance", { name: "dev" });
  assert.match(await failed("search_apps", { instance: "prd" }), /Unknown instance "prd"\. Did you mean prod\? Registered: dev, prod\./);
});

test("self_test reports the server, the user and permissions on an app", async () => {
  const text = await ok("self_test", { app: "storefront" });
  assert.match(text, /Argo CD v3\.0\.0\+abcdef0/);
  assert.match(text, /apps you can see: 5/);
  assert.match(text, /sync: allowed/);
  assert.match(text, /promote and other Rollout actions: unknown/);
});

test("search_apps finds apps by name, alias, address, image and state", async () => {
  const names = async (args: Record<string, unknown>): Promise<string[]> =>
    [...(await ok("search_apps", args)).matchAll(/^- ([\w-]+):/gm)].map((match) => match[1]);
  assert.equal((await names({})).length, 5);
  assert.deepEqual(await names({ query: "forum" }), ["help-forum"]);
  assert.deepEqual(await names({ query: "쇼핑몰" }), ["storefront"]);
  assert.deepEqual(await names({ query: "https://www.example.com/cart?id=1" }), ["storefront"]);
  assert.deepEqual(await names({ query: "https://forum.example.com" }), ["help-forum"]);
  assert.deepEqual(await names({ query: "worker:9" }), ["batch-worker"]);
  assert.deepEqual(await names({ query: "retail 1.5.0" }), ["storefront"]);
  assert.deepEqual(await names({ health_status: "Suspended", sync_status: "OutOfSync" }), ["help-forum"]);
  assert.match(await ok("search_apps", { limit: 2 }), /… 3 more/);
  assert.match(await ok("search_apps", { query: "storefrnt" }), /None of the 5 apps match "storefrnt"\.\nSimilar names: storefront\./);
  assert.match(await ok("search_apps", { query: "new.example.com" }), /nor the Istio routes of these apps have new\.example\.com\..*"aliases": \{"new\.example\.com"/);
});

test("an address finds the apps whose Istio routes serve it", async () => {
  const names = (text: string): string[] => [...text.matchAll(/^- ([\w-]+):/gm)].map((match) => match[1]);
  server.apps.set("podcast-web", istioApp("podcast-web", ["podcast.example.com", "shop.example.com"]));
  server.apps.set("shop-api", istioApp("shop-api", ["*.api.example.com"]));

  const text = await ok("search_apps", { query: "https://podcast.example.com/episodes/1" });
  assert.deepEqual(names(text), ["podcast-web"]);
  assert.match(text, /images: registry\.example\.com\/podcast-web:1\n +addresses: podcast\.example\.com, shop\.example\.com$/);
  assert.deepEqual(names(await ok("search_apps", { query: "podcast.example.com/episodes" })), ["podcast-web"]);
  assert.deepEqual(names(await ok("search_apps", { query: "v1.api.example.com" })), ["shop-api"]);
  assert.deepEqual(names(await ok("search_apps", { query: "api.example" })), ["shop-api"]);
  const shared = await ok("search_apps", { query: "shop.example.com" });
  assert.deepEqual(names(shared), ["podcast-web", "storefront"]);
  assert.match(shared, /Several apps serve shop\.example\.com; the path decides/);
  assert.match(await ok("get_app", { app: "podcast-web" }), /\naddresses: podcast\.example\.com, shop\.example\.com\n/);
  assert.match(await failed("get_app", { app: "podcast.example.com" }), /If it is an address, use search_apps/);

  const lookups = (): number => server.count("GET", "/managed-resources");
  const before = lookups();
  await ok("search_apps", { query: "podcast" });
  await ok("search_apps", { query: "worker:9" });
  await ok("search_apps", { query: "podcast.example.com", project: "jobs" });
  assert.equal(lookups(), before);

  server.uncompared.add("shop-api");
  assert.match(await ok("search_apps", { query: "podcast.example.com" }), /- podcast-web: [^]*\nThe Istio routes of these apps could not be read.*: shop-api\.$/);
  assert.match(await ok("get_app", { app: "shop-api" }), /addresses: the hosts of its Istio routes could not be read/);
  server.uncompared.clear();

  const many = Array.from({ length: 500 }, (_, i) => `routed-${i}`);
  for (const name of many) server.apps.set(name, istioApp(name, [`${name}.example.com`]));
  const beforeMany = lookups();
  assert.match(await ok("search_apps", { query: "podcast.example.com" }), /Istio routes were not searched, because 502 apps have them\. Pass project/);
  assert.equal(lookups(), beforeMany);
  for (const name of many) server.apps.delete(name);
  server.apps.delete("podcast-web");
  server.apps.delete("shop-api");
});

test("get_app shows the state and leaves out Helm values", async () => {
  const text = await ok("get_app", { app: "쇼핑몰" });
  assert.match(text, /^\[instance: dev\]\n\[alias: 쇼핑몰 → storefront\]\nstorefront: health Suspended, sync Synced/);
  assert.match(text, /auto-sync: on \(prune on, self-heal on\)/);
  assert.match(text, /deployed: bbbbbbb, .* by auto-sync \(history id 11\)/);
  assert.match(text, /rollouts: storefront; use get_rollout/);
  assert.match(text, /web: http:\/\/localhost:\d+\/applications\/argocd\/storefront/);
  assert.doesNotMatch(text, /should-not-be-shown/);
  assert.match(await ok("get_app", { app: "batch-worker" }), /condition: OrphanedResourceWarning/);
  assert.match(await ok("get_app", { app: "empty-app" }), /deployed: no deployment recorded by Argo CD/);
});

test("auto-sync that v3.1 and later can switch off counts as off", async () => {
  const app = server.apps.get("storefront")?.app as { spec: { syncPolicy: { automated: Record<string, unknown> } } };
  app.spec.syncPolicy.automated.enabled = false;
  assert.match(await ok("get_app", { app: "storefront" }), /auto-sync: off/);
  delete app.spec.syncPolicy.automated.enabled;
});

test("get_app_diff lists the fields that a sync would change", async () => {
  const text = await ok("get_app_diff", { app: "help-forum" });
  assert.match(text, /2 of 2 resources differ from Git/);
  assert.match(text, /compared with: bbbbbbb Release 1\.5\.0 \(Sam Dev,/);
  assert.match(text, /data\.FEATURE_X: "off" → "on"/);
  assert.match(text, /data\.REMOVED: "1" → \(absent\)/);
  assert.match(text, /\+ Secret web\/new-secret: does not exist yet/);
  assert.match(await ok("get_app_diff", { app: "storefront" }), /0 of 1 resources differ/);
  assert.match(await ok("get_app_diff", { app: "help-forum", kind: "configmap" }), /1 of 1 resources differ/);
});

test("get_app_history names commits and survives a missing one", async () => {
  const text = await ok("get_app_history", { app: "storefront", limit: 1 });
  assert.match(text, /1 of 2 deployments, newest first\n- id 11: .* by auto-sync\n +bbbbbbb Release 1\.5\.0/);
  assert.match(text, /this is the current deployment/);
  assert.doesNotMatch(text, /did not record who/);
  const unnamed = await ok("get_app_history", { app: "multi-source" });
  assert.match(unnamed, /- id 1: 2026-12-01T00:00:00Z \([^)]+\)\n +chart redis 18\.0\.0\n +bbbbbbb Release 1\.5\.0/);
  assert.match(unnamed, /\nWhere nobody is named, Argo CD did not record who started the deployment\.$/);
  assert.match(await ok("get_app", { app: "multi-source" }), /deployed: 18\.0\.0, bbbbbbb, 2026-12-01T00:00:00Z \([^)]+\) \(history id 1\)/);
  assert.match(await ok("get_app_history", { app: "batch-worker" }), /Argo CD has recorded no deployment of batch-worker/);

  const app = server.apps.get("help-forum")?.app as { status: { history: { revision: string }[] } };
  const [entry] = app.status.history;
  const known = entry.revision;
  entry.revision = "c".repeat(40);
  assert.match(await ok("get_app_history", { app: "help-forum" }), /- id 3: .*\n +ccccccc\n/);
  entry.revision = known;
});

test("list_resources combines sync state, health and pods", async () => {
  const text = await ok("list_resources", { app: "help-forum" });
  assert.match(text, /6 of 6 resources/);
  assert.match(text, /- ConfigMap web\/forum-config: OutOfSync/);
  assert.match(text, /- Rollout web\/help-forum: Suspended \(CanaryPauseStep\), Synced/);
  assert.match(await ok("list_resources", { app: "batch-worker", kind: "pod", health_status: "degraded" }), /1 of 3 resources\n- Pod .*CrashLoopBackOff, Containers 0\/1/);
  assert.match(await ok("list_resources", { app: "batch-worker", kind: "Service" }), /Kinds in this app: Deployment, Pod, ReplicaSet/);
  assert.match(await ok("list_resources", { app: "empty-app" }), /empty-app has no resources/);
});

test("get_resource finds the resource by kind and name", async () => {
  const text = await ok("get_resource", { app: "storefront", kind: "rollout", name: "storefront" });
  assert.match(text, /Rollout web\/storefront\n\{/);
  assert.doesNotMatch(text, /managedFields/);
  assert.match(await failed("get_resource", { app: "storefront", kind: "Pod", name: "storefront" }), /no live Pod named "storefront"\. Live resources: Pod web\/storefront-/);
  assert.match(await failed("get_resource", { app: "storefront", kind: "Pod" }), /"name" is required/);
});

test("get_rollout tells what serves users and whether a promotion is waiting", async () => {
  const blueGreen = await ok("get_rollout", { app: "storefront" });
  assert.match(blueGreen, /BlueGreen, Paused/);
  assert.match(blueGreen, /promotion: waiting \(BlueGreenPause\) since .*nothing continues until someone promotes it/);
  assert.match(blueGreen, /serving users: oldhash, 2 of 2 pods healthy.*\n +app: registry\.example\.com\/storefront:1\.4\.0/);
  assert.match(blueGreen, /newest version: newhash, 2 of 2 pods healthy.*\n +app: registry\.example\.com\/storefront:1\.5\.0/);
  assert.match(blueGreen, /actions Argo CD offers now: abort, promote-full, restart, resume$/);
  assert.match(await ok("get_rollout", { app: "help-forum" }), /steps \(1 of 4 done\): send 25% to the new version → \[now: pause until promoted\]/);
  assert.match(await ok("get_rollout", { app: "batch-worker" }), /has no Rollout, so nothing has to be promoted/);
});

test("get_events reads one resource, or the Application itself", async () => {
  assert.match(await ok("get_events", { app: "storefront", kind: "Pod", name: "storefront-newhash-1" }), /Warning BackOff x7: Back-off restarting/);
  assert.match(await ok("get_events", { app: "storefront" }), /No recent events for the Application storefront itself/);
  assert.match(await failed("get_events", { app: "storefront", kind: "Pod" }), /"name" is required/);
});

test("get_logs merges the newest lines of all pods by time", async () => {
  const text = await ok("get_logs", { app: "storefront", tail: 5 });
  const lines = [...text.matchAll(/^2026-\S+ \[(\d)\] request (\d+)/gm)].map((match) => [match[1], match[2]]);
  assert.deepEqual(lines, [["4", "298"], ["1", "299"], ["2", "299"], ["3", "299"], ["4", "299"]]);
  const onePod = await ok("get_logs", { app: "storefront", pod: "newhash-2", tail: 3 });
  assert.match(onePod, /\[1\] storefront-newhash-2, container app, 3 lines/);
  assert.match(await failed("get_logs", { app: "storefront", pod: "nope" }), /No pod name contains "nope"\. Pods: storefront-/);
  assert.match(await failed("get_logs", { app: "empty-app" }), /empty-app has no pods/);
});

test("get_logs searches the whole time range instead of the newest lines", async () => {
  const text = await ok("get_logs", { app: "storefront", filter: "PAYMENT" });
  assert.match(text, /4 of 4 lines that match "PAYMENT" from the last 1h/);
  const search = server.requests.filter((r) => r.path.endsWith("/logs")).at(-1);
  assert.equal(search?.query.get("tailLines"), null);
  assert.equal(search?.query.get("sinceSeconds"), "3600");
  assert.match(await ok("get_logs", { app: "storefront", pod: "oldhash-1", filter: "!request", since: "2h" }), /1 of 1 lines .*\n.*\n.*ERROR payment/);
  assert.match(await failed("get_logs", { app: "storefront", since: "yesterday" }), /"since" must be a duration/);
});

test("get_logs picks the application container and reports what cannot be read", async () => {
  assert.match(await ok("get_logs", { app: "batch-worker" }), /container worker \(other containers: istio-proxy\), 1 lines\n.*worker started/);
  const worker = server.apps.get("batch-worker");
  assert.ok(worker);
  const { containers, manifests } = worker;
  for (const [names, annotated, expected] of [
    [["uploader", "batch-worker"], "uploader", "batch-worker (other containers: uploader)"],
    [["batch", "batch-worker"], "batch", "batch-worker (other containers: batch)"],
    [["batch-worker", "job"], "job", "job (other containers: batch-worker)"],
    [["uploader", "job"], "uploader", "uploader (other containers: job)"],
  ] as [string[], string, string][]) {
    const metadata = { name: "batch-worker-abc-1", annotations: { "kubectl.kubernetes.io/default-container": annotated } };
    worker.containers = { "batch-worker-abc-1": names };
    worker.manifests = { "Pod/batch-worker-abc-1": { metadata, spec: { containers: names.map((name) => ({ name })) } } };
    assert.ok((await ok("get_logs", { app: "batch-worker" })).includes(`, container ${expected}, 1 lines`), expected);
  }
  Object.assign(worker, { containers, manifests });
  const wrong = await ok("get_logs", { app: "batch-worker", container: "nope", filter: "anything" });
  assert.match(wrong, /0 lines: container nope is not valid for pod/);

  server.gonePods.add("storefront-oldhash-1");
  server.brokenPods.add("storefront-oldhash-2");
  const partial = await ok("get_logs", { app: "storefront", tail: 8 });
  assert.match(partial, /storefront-oldhash-1, container app, 0 lines: the pod no longer exists/);
  assert.match(partial, /storefront-oldhash-2, container app, 8 lines: the server closed the log early/);
  assert.match(partial, /storefront-newhash-1, container app, 8 lines\n/);
  server.gonePods.clear();
  server.brokenPods.clear();
});

test("get_logs drops the oldest lines when the text gets too long", async () => {
  const logs = server.apps.get("batch-worker")?.logs ?? {};
  const original = logs["batch-worker-abc-1"];
  logs["batch-worker-abc-1"] = Array.from({ length: 500 }, (_, i) => ({ ts: new Date(Date.UTC(2026, 11, 28, 0, 0, i)).toISOString(), line: `${i} ${"x".repeat(200)}` }));
  const text = await ok("get_logs", { app: "batch-worker", tail: 500 });
  assert.ok(text.length < 41_000);
  assert.match(text, /\(\d+ older lines left out/);
  assert.match(text, /\] 499 x+$/);
  logs["batch-worker-abc-1"] = original;
});

test("a wrong app name and a missing permission are told apart", async () => {
  assert.match(await failed("get_app", { app: "storefrnt" }), /"storefrnt" is not one of the 5 apps you can see here.*Similar names: storefront\./);
  assert.match(await failed("get_app", {}), /"app" is required\. Use search_apps/);
  server.deniedLogs.add("storefront");
  assert.match(await failed("get_logs", { app: "storefront" }), /HTTP 403: permission denied: logs, get\. You can see the app "storefront"/);
  server.deniedLogs.clear();
});

test("an app outside the namespace of Argo CD is reported as not supported", async () => {
  const [name, fixture] = [...server.apps][0];
  server.apps.set("team-api", { ...fixture, app: { ...fixture.app, metadata: { name: "team-api", namespace: "team-a" } } });
  assert.match(await ok("search_apps", { query: "team-api" }), /- team-api: /);
  assert.match(await failed("get_app", { app: "team-api" }), /"team-api" is in the namespace team-a\. argocd-mcp supports only apps in the namespace of Argo CD \(argocd\)\./);
  assert.match(await ok("get_app", { app: name }), /health /);
  server.apps.delete("team-api");
});

test("nothing visible is explained as a missing permission", async () => {
  server.denied = new Set(server.apps.keys());
  assert.match(await ok("search_apps"), /cannot see any app on this instance/);
  server.denied.clear();
});

test("the tools never ask Argo CD to change anything", () => {
  assert.deepEqual([...new Set(server.requests.map((r) => r.method))], ["GET"]);
  assert.ok(server.requests.every((r) => !r.query.has("refresh")));
});
