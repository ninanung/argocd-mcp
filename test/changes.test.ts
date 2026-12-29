import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { BLUE_GREEN, CANARY, createShop, SHA_NEXT, SHA_SAME } from "./change-fixtures.ts";
import { SHA_NEW, SHA_OLD } from "./fixtures.ts";
import { TestEnv, until } from "./harness.ts";
import type { McpSession, ToolText } from "./harness.ts";
import type { MockController } from "./mock-controller.ts";
import type { RolloutSpec } from "./mock-rollouts.ts";

const ALLOWED = { token: "static-api-key", changes: { apps: ["checkout"] } };
const ACTION = "/api/v1/applications/checkout/resource/actions";

class Scene {
  readonly env: TestEnv;
  readonly app: MockController;
  readonly session: McpSession;

  private constructor(env: TestEnv, app: MockController, session: McpSession) {
    this.env = env;
    this.app = app;
    this.session = session;
  }

  static async create(t: TestContext, strategy: RolloutSpec["strategy"] = BLUE_GREEN): Promise<Scene> {
    const env = await TestEnv.create(t);
    const app = createShop("checkout", strategy);
    env.server.apps.set("checkout", app.fixture);
    env.register(ALLOWED);
    return new Scene(env, app, await env.session());
  }

  /** Method, path and content of every request that could have changed something. */
  get sent(): [string, string, unknown][] {
    const changes = this.env.server.requests.filter(({ method }) => method !== "GET");
    return changes.map(({ method, path, body }) => [method, path, body && JSON.parse(body)]);
  }

  call(tool: string, args: Record<string, unknown> = {}): Promise<ToolText> {
    return this.session.call(tool, { instance: "dev", app: "checkout", ...args });
  }

  async preview(tool: string, args: Record<string, unknown> = {}): Promise<{ text: string; code: string }> {
    const { text, isError } = await this.call(tool, args);
    assert.equal(isError, false, text);
    const code = text.match(/confirm: "([0-9a-f]{8})"\.$/)?.[1];
    assert.ok(code, text);
    return { text, code };
  }

  async carryOut(tool: string, args: Record<string, unknown> = {}): Promise<string> {
    const { code } = await this.preview(tool, args);
    const { text, isError } = await this.call(tool, { ...args, confirm: code });
    assert.equal(isError, false, text);
    return text;
  }

  async refused(tool: string, args: Record<string, unknown>, expected: RegExp): Promise<void> {
    const { text, isError } = await this.call(tool, args);
    assert.equal(isError, true, text);
    assert.match(text, expected);
  }
}

describe("changes", { concurrency: 5 }, () => {
  test("sync, promotion and rollback do what their previews say", async (t) => {
    const scene = await Scene.create(t);
    const sync = await scene.preview("sync_app");
    for (const expected of [
      /^\[instance: dev\]\nPreview of the sync of checkout\. Nothing has been changed yet\./,
      /deployed now: aaaaaaa Release 1\.4\.0 .*\nto deploy: bbbbbbb Release 1\.5\.0 /,
      /image of Rollout web\/checkout, container app: registry\.example\.com\/checkout:1\.4\.0 → registry\.example\.com\/checkout:1\.5\.0/,
      /Rollout web\/checkout \(BlueGreen\): new pods start next to the old ones\. Users get them only after a promotion/,
      /runs as PreSync hook: Job web\/migrate/,
      /no longer in Git, but kept unless prune is true: ConfigMap web\/old-config/,
      /2 resources change \(now → after the sync\):\n~ ConfigMap web\/shop-config\n +data\.TIMEOUT: "10" → "20"/,
      /Otherwise their request is the approval: call this tool again with the same arguments and confirm: "\w{8}"\.$/,
    ]) {
      assert.match(sync.text, expected);
    }
    assert.deepEqual(scene.sent, []);

    const synced = await scene.call("sync_app", { confirm: sync.code });
    assert.match(synced.text, /The sync of checkout succeeded\. Deployed: bbbbbbb \(history id 8\)\.\ncheckout waits for a promotion\./);
    const [[method, path, content]] = scene.sent as [string, string, { infos: { name: string }[] }][];
    assert.deepEqual([method, path], ["POST", "/api/v1/applications/checkout/sync"]);
    assert.deepEqual({ ...content, infos: content.infos.map(({ name }) => name) }, { name: "checkout", revision: SHA_NEW, prune: false, infos: ["argocd-mcp"] });

    const promotion = await scene.preview("promote_rollout");
    assert.match(promotion.text, /All users get the newest version at once\. The pods of the previous version stay for 10m\./);
    const promoted = await scene.call("promote_rollout", { confirm: promotion.code });
    assert.match(promoted.text, /The promotion of Rollout web\/checkout is done\. All users get the newest version\./);
    assert.match(promoted.text, /older version: v140, 2 of 2 pods healthy, .*, kept until \S+ \(in 9m\)/);
    assert.deepEqual(scene.sent[1], ["POST", ACTION, "resume"]);

    const rollback = await scene.preview("rollback_app", { id: 7 });
    assert.match(rollback.text, /runs now: bbbbbbb .*\ngoes back to: aaaaaaa /);
    assert.match(rollback.text, /pods of this version still run, so all users get it at once, without a pause for a promotion\. That holds until/);
    assert.match(rollback.text, /A rollback runs no hooks, so these do not run: Job web\/migrate\./);
    assert.match(rollback.text, /\+ ConfigMap web\/old-config: is not part of the version that runs now; it is created/);
    const back = await scene.call("rollback_app", { id: "7", confirm: rollback.code });
    assert.match(back.text, /The rollback of checkout to history id 7 succeeded\. Deployed: aaaaaaa \(history id 9\)\.\ncheckout is healthy\./);
    assert.deepEqual(scene.sent[2], ["POST", "/api/v1/applications/checkout/rollback", { name: "checkout", id: 7, prune: false }]);
    assert.equal(scene.sent.length, 3);
  });

  test("an aborted update starts again at once while its pods still run", async (t) => {
    const scene = await Scene.create(t);
    await scene.carryOut("sync_app");
    const aborted = await scene.carryOut("abort_rollout");
    assert.match(aborted, /The abort of Rollout web\/checkout is done\. Argo CD shows the app as Degraded until retry_rollout/);
    assert.match(aborted, /serving users: v140, .*\n.*\nnewest version: v150, 2 of 2 pods healthy, .*, kept until/);
    await scene.refused("promote_rollout", {}, /was aborted, so nothing waits for a promotion\. retry_rollout starts it again/);
    assert.match((await scene.preview("retry_rollout")).text, /still run, so all users get it at once, without another pause/);
    assert.match(await scene.carryOut("retry_rollout"), /The retry of Rollout web\/checkout is done\. All users get the newest version\./);
    assert.deepEqual(scene.sent.slice(1).map(([, , action]) => action), ["abort", "retry"]);
  });

  test("a canary goes on as far as the caller says", async (t) => {
    const scene = await Scene.create(t, CANARY);
    assert.match((await scene.preview("sync_app")).text, /\(Canary\): it goes through its steps: send 25% to the new version → pause until promoted → /);
    await scene.carryOut("sync_app");
    await scene.refused("promote_rollout", {}, /This canary has steps left: send 50% to the new version → pause 10m\. Ask the user/);
    await scene.refused("promote_rollout", { to: "end" }, /"to" must be next or full/);
    const next = await scene.carryOut("promote_rollout", { to: "next" });
    assert.match(next, /it went on until the next pause\.\n.*\npromotion: waiting .*; continues by itself at/);
    assert.match(next, /\nstable version: v140,/);
    assert.match((await scene.preview("rollback_app", { id: 7 })).text, /this is the stable version\. The running update ends, and all users get the stable version back without the steps/);
    assert.match(await scene.carryOut("promote_rollout", { to: "full" }), /The promotion of Rollout web\/checkout is done/);
    assert.deepEqual(scene.sent.slice(1).map(([, , action]) => action), ["resume", "promote-full"]);
  });

  test("prune is part of what a code stands for", async (t) => {
    const scene = await Scene.create(t);
    const { code } = await scene.preview("sync_app");
    await scene.refused("sync_app", { prune: true, confirm: code }, /Nothing was changed\. The code "\w+" does not fit[^]*\n- ConfigMap web\/old-config: no longer in Git; it is deleted/);
    assert.deepEqual(scene.sent, []);
    await scene.carryOut("sync_app", { prune: true });
    assert.equal((scene.sent[0][2] as { prune: boolean }).prune, true);
  });

  test("a commit that changes the app needs a new preview, another one does not", async (t) => {
    const scene = await Scene.create(t);
    const { code } = await scene.preview("sync_app");
    scene.app.head = SHA_NEXT;
    scene.app.refresh();
    await scene.refused("sync_app", { confirm: code }, /Nothing was changed\.[^]*This is the new preview:[^]*checkout:1\.6\.0/);
    assert.deepEqual(scene.sent, []);
    scene.app.head = SHA_SAME;
    scene.app.refresh();
    const { text } = await scene.call("sync_app", { confirm: code });
    assert.match(text, /The sync of checkout succeeded\. Deployed: ccccccc/);
  });

  test("a preview looks for new commits first", async (t) => {
    const scene = await Scene.create(t);
    scene.app.head = SHA_NEXT;
    assert.match((await scene.preview("sync_app")).text, /to deploy: ddddddd/);
  });

  test("what cannot work is refused before anything is sent", async (t) => {
    const scene = await Scene.create(t);
    const { env, app } = scene;
    await scene.refused("sync_app", { instance: undefined }, /"instance" is required\. A change never goes to the active instance on its own/);
    await scene.refused("sync_app", { app: "storefront" }, /Changes on "dev" are allowed only for the apps checkout\. storefront \(project retail\) is not among them/);
    await scene.refused("rollback_app", {}, /"id" is required\. Recent deployments, newest first .*:\n- id 7: aaaaaaa, .* by dana@example\.com/);
    await scene.refused("rollback_app", { id: 99 }, /no deployment with the history id "99"/);
    assert.match((await scene.call("promote_rollout")).text, /is fully promoted already/);
    assert.match((await scene.call("abort_rollout")).text, /No update of Rollout web\/checkout is running/);
    assert.match((await scene.call("terminate_sync")).text, /nothing to stop/);
    app.closeWindow();
    await scene.refused("sync_app", {}, /A sync window of the project retail does not allow it now \(deny from 0 22 \* \* \* for 8h\)/);
    app.openWindow();
    env.server.forbidden.add("sync");
    await scene.refused("sync_app", {}, /Your Argo CD account may not sync checkout/);
    env.server.forbidden.clear();
    assert.deepEqual(scene.sent, []);
  });

  test("a refusal by Argo CD itself is reported as such", async (t) => {
    const scene = await Scene.create(t);
    const { code } = await scene.preview("sync_app");
    scene.env.server.onChange = () => scene.app.closeWindow();
    await scene.refused("sync_app", { confirm: code }, /Nothing was changed\. .*cannot sync: blocked by sync window/);
  });

  test("a lost answer is looked up in the state of the app", async (t) => {
    const scene = await Scene.create(t);
    scene.env.server.lostAnswers = "after";
    assert.match(await scene.carryOut("sync_app"), /succeeded\. [^]*got lost, but the app shows that the sync of checkout was carried out\./);
    scene.env.server.lostAnswers = "before";
    const { code } = await scene.preview("promote_rollout");
    await scene.refused("promote_rollout", { confirm: code }, /It is not known whether the promotion of .* was carried out[^]*showed no sign of it within 10s\.\nLook at the app/);
    assert.equal(scene.sent.length, 2, "nothing is sent again");
  });

  test("a failed hook is named with its message", async (t) => {
    const scene = await Scene.create(t);
    scene.app.hookFailure = "Job has reached the specified backoff limit";
    const { code } = await scene.preview("sync_app");
    await scene.refused("sync_app", { confirm: code }, /The sync of checkout failed: one or more .*\n- Job web\/migrate \(PreSync hook\) failed: Job has reached/);
  });

  test("a running sync can be stopped, and nothing else starts meanwhile", async (t) => {
    const scene = await Scene.create(t);
    scene.app.hookMs = 60_000;
    const { code } = await scene.preview("sync_app");
    const both = [scene.call("sync_app", { confirm: code }), scene.call("sync_app", { confirm: code })];
    await until(() => scene.sent.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    await scene.refused("rollback_app", { id: 7 }, /An operation of checkout is running already \(Running, .*waiting for completion of hook/);
    assert.match((await scene.call("wait_for_app", { timeout: 1 })).text, /did not come to rest within 1s\.\nlast operation: Running/);
    assert.match(await scene.carryOut("terminate_sync"), /The operation was stopped: Failed, .*Operation terminated/);
    assert.deepEqual(scene.sent.map(([method]) => method), ["POST", "DELETE"]);
    const texts = (await Promise.all(both)).map(({ text }) => text).sort();
    assert.match(texts.join("\n"), /Nothing was changed\. Another call is changing checkout right now/);
    assert.match(texts.join("\n"), /The sync of checkout failed: Operation terminated/);
  });

  test("an operation that a sync window blocks ends only when the window opens", async (t) => {
    const scene = await Scene.create(t);
    scene.app.closeWindow();
    scene.app.rollback(7);
    await until(() => (scene.app.fixture.app.status as { operationState?: unknown }).operationState !== undefined);
    assert.match((await scene.call("wait_for_app")).text, /A sync window blocks the operation\. It runs once the window allows it/);
    assert.match(await scene.carryOut("terminate_sync"), /Argo CD accepted the termination\. A sync window blocks the operation\. Argo CD ends it only after/);
    assert.match((await scene.call("terminate_sync")).text, /is being stopped already\. A sync window blocks/);
    scene.app.openWindow();
    assert.match((await scene.call("wait_for_app")).text, /last operation: Failed, .*Operation terminated\ncheckout is healthy/);
  });

  test("a rollback that did not finish can be started again", async (t) => {
    const scene = await Scene.create(t);
    await scene.carryOut("sync_app");
    const { status } = scene.app.fixture.app as { status: { operationState?: { phase: string; operation: { sync: Record<string, unknown> } } } };
    scene.app.rollback(7);
    await until(() => status.operationState?.phase === "Running");
    scene.app.terminate();
    await until(() => status.operationState?.phase === "Failed");
    const { text } = await scene.preview("rollback_app", { id: 7 });
    assert.match(text, /runs now: bbbbbbb .*\nlast operation: Failed, .*Operation terminated\nThe cluster may hold parts of more than one version\..*\ngoes back to: aaaaaaa /);
    assert.match(text, /\n3 resources differ between the two versions/);
    assert.match(await scene.carryOut("rollback_app", { id: 7 }), /succeeded\. Deployed: aaaaaaa/);
    assert.match((await scene.call("rollback_app", { id: 7 })).text, /already runs what history id 7 describes \(aaaaaaa\), so a rollback would change nothing/);

    Object.assign(status.operationState?.operation.sync ?? {}, { revision: SHA_NEW, resources: [{ kind: "ConfigMap", name: "shop-config" }] });
    const afterPart = await scene.preview("rollback_app", { id: 7 });
    assert.match(afterPart.text, /last operation: Succeeded \(only selected resources\), [^]*\nNo resource differs between the two versions\.\n/);
  });

  test("a pause that ends by itself soon is waited for", async (t) => {
    const scene = await Scene.create(t, { canary: { steps: [{ setWeight: 50 }, { pause: { duration: "2s" } }] } });
    assert.match(await scene.carryOut("sync_app"), /checkout is healthy\.\nAll users get the newest version of its Rollouts\./);
  });

  test("an app with auto-sync gets the newest commit and no rollback", async (t) => {
    const scene = await Scene.create(t);
    Object.assign(scene.app.fixture.app.spec as object, { syncPolicy: { automated: {} } });
    assert.match((await scene.preview("sync_app")).text, /Auto-sync is on\. Argo CD then accepts no fixed commit/);
    assert.ok(scene.env.server.requests.every(({ query }) => !query.has("refresh")), "a refresh could deploy new commits");
    await scene.carryOut("sync_app");
    assert.deepEqual(Object.keys(scene.sent[0][2] as object), ["name", "prune", "infos"]);
    await scene.refused("rollback_app", { id: 7 }, /refuses a rollback of checkout because auto-sync is on\. Revert the commit in Git/);
  });

  test("servers from v3.1 on get the newer form of a Rollout action", async (t) => {
    const scene = await Scene.create(t);
    scene.env.server.version = "v3.4.0+abcdef0";
    await scene.carryOut("sync_app");
    await scene.carryOut("promote_rollout");
    const content = { name: "checkout", namespace: "web", resourceName: "checkout", version: "v1alpha1", group: "argoproj.io", kind: "Rollout", action: "resume" };
    assert.deepEqual(scene.sent[1], ["POST", `${ACTION}/v2`, content]);
  });

  test("the audit log keeps what was sent", async (t) => {
    const scene = await Scene.create(t);
    await scene.carryOut("sync_app");
    const entries = readFileSync(scene.env.home.file("audit.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { status: string; request?: { body: { revision: string } } });
    assert.deepEqual(entries.map(({ status }) => status), ["ok", "sent", "ok"]);
    assert.equal(entries[1].request?.body.revision, SHA_NEW);
  });
});

describe("the permission to change something", () => {
  test("no tool for changes is offered unless the instances file allows one", async (t) => {
    const env = await TestEnv.create(t);
    env.register({ token: "static-api-key" });
    const session = await env.session();
    const tools = await session.tools();
    assert.equal(tools.length, 14);
    assert.ok(tools.every(({ annotations }) => annotations?.destructiveHint !== true));
    assert.match((await session.call("list_instances")).text, /changes: switched off/);
    const { text, isError } = await session.call("sync_app", { instance: "dev", app: "storefront" });
    assert.ok(isError);
    assert.match(text, /Changes are switched off for "dev"\. Only the user should change that: in .*instances\.json/);
  });

  test("a wider permission needs a restart, a narrower one does not", async (t) => {
    const scene = await Scene.create(t);
    const tools = (await scene.session.tools()).filter(({ annotations }) => annotations?.destructiveHint);
    assert.deepEqual(tools.map(({ name }) => name).sort(), ["abort_rollout", "promote_rollout", "retry_rollout", "rollback_app", "sync_app", "terminate_sync"]);
    for (const { annotations, inputSchema } of tools) {
      assert.deepEqual([annotations?.readOnlyHint, annotations?.idempotentHint], [false, undefined]);
      assert.deepEqual(inputSchema.required, ["instance", "app"]);
    }
    scene.env.register({ ...ALLOWED, changes: { projects: ["retail"] } });
    await scene.preview("sync_app");
    await scene.refused("sync_app", { app: "storefront" }, /were allowed after argocd-mcp started\. Ask the user to restart it first/);
    assert.match((await scene.call("list_instances")).text, /changes: allowed for all apps of the projects retail \(retail only after a restart of argocd-mcp\)/);
    scene.env.register({ token: "static-api-key" });
    await scene.refused("sync_app", {}, /Changes are switched off for "dev"/);
    for (const changes of [{ apps: ["*"] }, { apps: [] }, {}, { app: ["checkout"] }, true]) {
      scene.env.register({ ...ALLOWED, changes });
      assert.match((await scene.call("list_instances")).text, /"changes/, JSON.stringify(changes));
    }
    assert.deepEqual(scene.sent, []);
  });
});
