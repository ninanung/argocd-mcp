import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { judgeRollout } from "../dist/app-state.js";
import { toResourceNode } from "../dist/argocd-model.js";
import { mapLimit, sleep } from "../dist/async.js";
import { SessionStore } from "../dist/auth/session-store.js";
import { StaticTokenAuth } from "../dist/auth/static-token.js";
import { rolloutActionRequest, syncRequest } from "../dist/change-requests.js";
import { formatDuration, parseDuration } from "../dist/format.js";
import { diffJson, formatChange } from "../dist/json-diff.js";
import { describePromotion, readRollout } from "../dist/rollout.js";
import type { RawRollout } from "../dist/rollout.js";

const STARTED = "2026-12-27T01:00:00Z";

function promotion(manifest: RawRollout): string {
  return describePromotion(readRollout(manifest));
}

function blueGreenPause(blueGreen: Record<string, unknown>): RawRollout {
  return {
    spec: { strategy: { blueGreen } },
    status: { stableRS: "old", currentPodHash: "new", pauseConditions: [{ reason: "BlueGreenPause", startTime: STARTED }] },
  };
}

function canaryPause(duration?: string | number): RawRollout {
  return {
    spec: { strategy: { canary: { steps: [{ setWeight: 10 }, { pause: duration === undefined ? {} : { duration } }] } } },
    status: { stableRS: "old", currentPodHash: "new", currentStepIndex: 1, pauseConditions: [{ reason: "CanaryPauseStep", startTime: STARTED }] },
  };
}

test("a pause is reported with the time at which it ends by itself", () => {
  assert.match(promotion(blueGreenPause({ autoPromotionSeconds: 300 })), /continues by itself at 2026-12-27T01:05:00/);
  assert.match(promotion(blueGreenPause({ autoPromotionEnabled: false, autoPromotionSeconds: 300 })), /until someone promotes/);
  assert.match(promotion(blueGreenPause({})), /until someone promotes/);
  assert.match(promotion(canaryPause("10m")), /continues by itself at 2026-12-27T01:10:00/);
  assert.match(promotion(canaryPause(90)), /continues by itself at 2026-12-27T01:01:30/);
  assert.match(promotion(canaryPause()), /until someone promotes/);
  assert.match(promotion({ spec: { paused: true } }), /^waiting \(paused by hand\); nothing continues/);
});

test("a rollout that is not paused is described by its progress", () => {
  const status = { stableRS: "new", currentPodHash: "new" };
  assert.match(promotion({ status }), /fully promoted/);
  assert.match(promotion({ status: { ...status, stableRS: "old", abort: true } }), /aborted; the previous version keeps serving/);
  assert.match(promotion({ spec: { strategy: { canary: {} } }, status: { ...status, stableRS: "old" } }), /still rolling out/);
  const switched = { ...status, stableRS: "old", blueGreen: { activeSelector: "new" } };
  assert.match(promotion({ spec: { strategy: { blueGreen: {} } }, status: switched }), /already serves users/);
});

test("a pause counts as progress only when it ends in time", () => {
  const pause = blueGreenPause({ autoPromotionSeconds: 300 });
  const startTime = new Date().toISOString();
  const state = readRollout({ ...pause, status: { ...pause.status, pauseConditions: [{ reason: "BlueGreenPause", startTime }] } });
  assert.equal(judgeRollout(state), "waiting");
  assert.equal(judgeRollout(state, Date.now() + 600_000), "progressing");
  assert.equal(judgeRollout(readRollout(blueGreenPause({})), Infinity), "waiting");
});

test("a sync of an app with several sources names a revision for each of them", () => {
  const { path: url, body } = syncRequest("shop", { revisions: ["18.0.0", "abc"], prune: false, marker: "m" });
  assert.equal(url, "/applications/shop/sync");
  assert.deepEqual(body, { name: "shop", revisions: ["18.0.0", "abc"], sourcePositions: [1, 2], prune: false, infos: [{ name: "argocd-mcp", value: "m" }] });
});

test("only servers before v3.1 get the older form of a Rollout action", () => {
  const rollout = { group: "argoproj.io", version: "v1alpha1", kind: "Rollout", namespace: "web", name: "shop" };
  const isNewer = (version: string): boolean => rolloutActionRequest("shop", rollout, "resume", version).path.endsWith("/actions/v2");
  assert.deepEqual(["v2.14.3", "v3.0.0+abcdef0", "v3.1.0", "v3.10.1", "v4.0.0", "unknown"].map(isNewer), [false, false, true, true, true, true]);
});

test("named list items are compared by name", () => {
  const container = (name: string, image: string): Record<string, unknown> => ({ name, image });
  const changes = diffJson(
    { containers: [container("app", "app:1"), container("proxy", "proxy:1")], args: ["a", "b"] },
    { containers: [container("init", "init:1"), container("app", "app:2"), container("proxy", "proxy:1")], args: ["a"] }
  ).map(formatChange);
  assert.deepEqual(changes, [
    'containers[app].image: "app:1" → "app:2"',
    'containers[init]: (absent) → {"name":"init","image":"init:1"}',
    'args[1]: "b" → (absent)',
  ]);
  const reordered = diffJson({ env: [{ name: "A" }, { name: "B" }] }, { env: [{ name: "B" }, { name: "A" }] }).map(formatChange);
  assert.deepEqual(reordered, ['env (order): ["A","B"] → ["B","A"]']);
});

test("a changed text shows only its changed lines, and dotted keys stay readable", () => {
  const [change] = diffJson({ data: { "app.conf": "a\nb\nc\n" } }, { data: { "app.conf": "a\nB\nc\n" } });
  assert.equal(formatChange(change), 'data["app.conf"]:\n  from line 2\n  - b\n  + B');
  assert.match(formatChange({ path: "x", before: undefined, after: "y".repeat(500) }), /^x: \(absent\) → "y+… \(502 characters\)$/);
  assert.deepEqual(diffJson({ a: [1, { b: null }] }, { a: [1, { b: null }] }), []);
});

test("requests that run side by side stop after one of them failed", async () => {
  const started: number[] = [];
  const work = mapLimit(Array.from({ length: 50 }, (_, i) => i), 3, async (item) => {
    started.push(item);
    await sleep(1);
    if (item === 4) throw new Error("item 4 failed");
    return item * 2;
  });
  await assert.rejects(work, /item 4 failed/);
  await sleep(20);
  assert.ok(started.length <= 8, `${started.length} items were started`);
  assert.deepEqual(await mapLimit([1, 2, 3], 2, async (item) => item * 2), [2, 4, 6]);
});

test("durations are read and written", () => {
  assert.deepEqual(["90", "30m", "1h30m", "2d", "x", "", "10 m"].map(parseDuration), [90, 1800, 5400, 172_800, null, null, null]);
  assert.deepEqual([5, 60, 3_600, 5_400, 90_000].map(formatDuration), ["5s", "1m", "1h", "1h 30m", "1d 1h"]);
});

test("pod requests from newer servers are shown with their unit", () => {
  const info = (cpu: string, memory: string): Record<string, string> =>
    toResourceNode({ kind: "Pod", info: [{ name: "Containers", value: "1/1" }, { name: "cpu", value: cpu }, { name: "memory", value: memory }] }).info;
  assert.deepEqual(info("300", "536870912000"), { Containers: "1/1", "CPU request": "300m", "memory request": "512Mi" });
  assert.deepEqual(info("0", "0"), { Containers: "1/1" });
});

test("a configured token is described by its kind", () => {
  const describe = (claims: Record<string, unknown>): string =>
    new StaticTokenAuth(`x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`).describe();
  assert.equal(describe({ iss: "argocd", sub: "ci:apiKey" }), "API key of account ci, no expiry date");
  assert.equal(describe({ iss: "argocd", sub: "proj:web:deployer" }), "project token web:deployer, no expiry date");
  assert.match(describe({ iss: "argocd", sub: "admin:login", exp: 1 }), /^sign-in token of account admin, expired at 1970-/);
  assert.equal(describe({ iss: "https://sso.example.com", email: "a@example.com" }), "SSO token of a@example.com, no expiry date");
});

test("a lock left behind by a dead process does not block the next one", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "argocd-mcp-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new SessionStore(dir);
  await store.withLock("https://a.example.com", async () => {
    const [name] = readdirSync(dir);
    setImmediate(() => writeFileSync(path.join(dir, name), JSON.stringify({ owner: "someone", pid: 2 ** 30 })));
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  assert.equal(readdirSync(dir).length, 1, "a lock of someone else is left alone");
  const started = Date.now();
  assert.equal(await store.withLock("https://a.example.com", async () => "done"), "done");
  assert.ok(Date.now() - started < 1_000);
  assert.deepEqual(readdirSync(dir), []);
});
