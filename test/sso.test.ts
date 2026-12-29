import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import { LoginFlow } from "../dist/auth/login-flow.js";
import { SessionStore } from "../dist/auth/session-store.js";
import { TestEnv, until } from "./harness.ts";
import { MockArgocd } from "./mock-argocd.ts";

const ALWAYS_DUE_FOR_RENEWAL_SEC = 30;

function savedSession(env: TestEnv): { path: string; data: Record<string, string> } {
  const [file] = readdirSync(env.home.file("sessions")).filter((name) => name.endsWith(".json"));
  const path = env.home.file("sessions", file);
  return { path, data: JSON.parse(readFileSync(path, "utf8")) as Record<string, string> };
}

test("the first call signs in through the browser and saves the session", async (t) => {
  const env = await TestEnv.create(t);
  env.register();
  const session = await env.session();
  const result = await session.call("self_test");
  assert.equal(result.isError, false, result.text);
  assert.match(result.text, /user: user@example\.com/);
  assert.match(result.text, /valid for 23h 59m .*renewed automatically/);

  const { searchParams } = new URL(env.home.openedUrls[0]);
  assert.equal(searchParams.get("client_id"), "argo-cd-cli");
  assert.equal(searchParams.get("redirect_uri"), "http://localhost:8085/auth/callback");
  assert.equal(searchParams.get("code_challenge_method"), "S256");
  assert.equal(searchParams.get("scope"), "openid profile email groups federated:id offline_access");

  const { path, data } = savedSession(env);
  assert.equal(data.url, env.server.baseUrl);
  assert.equal(data.issuer, `${env.server.baseUrl}/api/dex`);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(env.home.file("sessions")).mode & 0o777, 0o700);
});

test("calls and processes share one sign-in", async (t) => {
  const env = await TestEnv.create(t);
  env.register();
  const [first, second] = await Promise.all([env.session(), env.session()]);
  const results = await Promise.all([first.call("search_apps"), first.call("self_test"), second.call("get_app", { app: "storefront" })]);
  assert.deepEqual(results.map((r) => r.isError), [false, false, false]);
  assert.equal(env.home.openedUrls.length, 1);
  assert.equal(env.server.dex.loginCount, 1);
});

test("an ending session is renewed once, however many processes need it", async (t) => {
  const env = await TestEnv.create(t);
  env.register();
  env.server.dex.idTokenTtlSec = ALWAYS_DUE_FOR_RENEWAL_SEC;
  await (await env.session()).call("self_test");
  const earlier = env.server.dex.refreshCount;
  env.server.dex.idTokenTtlSec = 24 * 3600;

  const sessions = await Promise.all([1, 2, 3, 4].map(() => env.session()));
  const results = await Promise.all(sessions.map((session) => session.call("self_test")));
  assert.deepEqual(results.map((r) => r.isError), [false, false, false, false]);
  assert.equal(env.server.dex.refreshCount - earlier, 1);
  assert.equal(env.home.openedUrls.length, 1);
  assert.deepEqual(readdirSync(env.home.file("sessions")).filter((name) => !name.endsWith(".json")), []);
});

test("a restart of the SSO server leads to a new sign-in", async (t) => {
  const env = await TestEnv.create(t);
  env.register();
  const session = await env.session();
  await session.call("self_test");
  env.server.dex.restart();
  const result = await session.call("search_apps");
  assert.equal(result.isError, false, result.text);
  assert.equal(env.home.openedUrls.length, 2);
});

test("a temporary SSO failure neither opens the browser nor drops the session", async (t) => {
  const env = await TestEnv.create(t);
  env.register();
  env.server.dex.idTokenTtlSec = ALWAYS_DUE_FOR_RENEWAL_SEC;
  const session = await env.session();
  await session.call("self_test");
  env.server.dex.tokenEndpointStatus = 500;
  const failed = await session.call("search_apps");
  assert.equal(failed.isError, true);
  assert.match(failed.text, /HTTP 303.*usually temporary/);
  env.server.dex.tokenEndpointStatus = 200;
  const works = await session.call("search_apps");
  assert.equal(works.isError, false, works.text);
  assert.equal(env.home.openedUrls.length, 1);
});

test("after a refused sign-in the page opens again only through the login tool", async (t) => {
  const env = await TestEnv.create(t);
  env.register();
  env.server.dex.loginError = "access_denied";
  const session = await env.session();
  const refused = await session.call("search_apps");
  assert.equal(refused.isError, true);
  assert.match(refused.text, /Login was refused.*Call the login tool/);

  env.server.dex.loginError = null;
  assert.equal((await session.call("search_apps")).isError, true);
  assert.equal(env.home.openedUrls.length, 1);

  const login = await session.call("login");
  assert.match(login.text, /Signed in to .* as user@example\.com/);
  assert.equal((await session.call("search_apps")).isError, false);
  assert.equal(env.home.openedUrls.length, 2);
});

test("without a browser the address is returned at once and stays usable", async (t) => {
  const env = await TestEnv.create(t);
  env.register();
  env.home.setBrowser("fail");
  const session = await env.session();
  const started = Date.now();
  const result = await session.call("search_apps");
  assert.equal(result.isError, true);
  assert.ok(Date.now() - started < 10_000);
  const address = result.text.match(/runs argocd-mcp: (\S+)/)?.[1] ?? "";
  assert.match(await (await fetch(address)).text(), /Signed in to Argo CD/);
  assert.equal((await session.call("search_apps")).isError, false);
  assert.equal(env.home.openedUrls.length, 1);
});

test("a cancelled call leaves the sign-in page usable", async (t) => {
  const env = await TestEnv.create(t);
  env.register();
  env.home.setBrowser("ignore");
  const session = await env.session();
  const controller = new AbortController();
  const cancelled = assert.rejects(session.call("search_apps", {}, controller.signal));
  await until(() => env.home.openedUrls.length === 1);
  controller.abort();
  await cancelled;
  await (await fetch(env.home.openedUrls[0])).text();
  assert.equal((await session.call("search_apps")).isError, false);
  assert.equal(env.home.openedUrls.length, 1);
});

test("a sign-in page that nobody finishes is not opened again on its own", async (t) => {
  const env = await TestEnv.create(t);
  const originalPath = process.env.PATH;
  process.env.PATH = env.home.bin;
  t.after(() => {
    process.env.PATH = originalPath;
  });
  env.home.setBrowser("ignore");
  const store = new SessionStore(env.home.file("sessions"));
  const flow = new LoginFlow(env.server.baseUrl, store, { toolWaitMs: 400, pageValidMs: 1_500 });

  await assert.rejects(flow.signIn(), /sign-in page is open in the browser/);
  await assert.rejects(flow.signIn(), /sign-in page is open in the browser/);
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  await assert.rejects(flow.signIn(), /nobody signed in/);
  assert.equal(env.home.openedUrls.length, 1);

  env.home.setBrowser("login");
  flow.reset();
  assert.equal((await flow.signIn()).url, env.server.baseUrl);
  assert.equal(env.home.openedUrls.length, 2);
});

test("login with force switches the user", async (t) => {
  const env = await TestEnv.create(t);
  env.register();
  const session = await env.session();
  await session.call("self_test");
  env.server.dex.user = "other@example.com";
  const result = await session.call("login", { force: true });
  assert.match(result.text, /as other@example\.com/);
  assert.match((await session.call("self_test")).text, /user: other@example\.com/);
});

test("several servers sign in one after another", async (t) => {
  const env = await TestEnv.create(t);
  const other = new MockArgocd("/argocd");
  await other.start();
  t.after(() => other.stop());
  env.home.writeInstances({
    instances: [
      { name: "dev", url: env.server.baseUrl },
      { name: "qa", url: `${other.baseUrl}/` },
    ],
  });
  const session = await env.session();
  const results = await Promise.all([session.call("search_apps"), session.call("search_apps", { instance: "qa" })]);
  assert.deepEqual(results.map((r) => r.isError), [false, false], results.map((r) => r.text).join("\n"));
  assert.match(results[1].text, /^\[instance: qa\]/);
  assert.equal(env.home.openedUrls.length, 2);
});

test("a server without SSO explains the other ways to sign in", async (t) => {
  const env = await TestEnv.create(t);
  env.register();
  env.server.sso = "none";
  const result = await (await env.session()).call("search_apps");
  assert.equal(result.isError, true);
  assert.match(result.text, /SSO is not set up on this server\. Add "token", or "username" and "password"/);
});
