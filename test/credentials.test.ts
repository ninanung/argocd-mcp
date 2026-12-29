import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { TestEnv } from "./harness.ts";

const PASSWORD_LOGIN = { username: "svc-bot", password: "correct-horse" };

test("a configured token is used as it is", async (t) => {
  const env = await TestEnv.create(t);
  env.register({ token: "static-api-key" });
  const result = await (await env.session()).call("self_test");
  assert.match(result.text, /user: ci-bot/);
  assert.equal(env.home.openedUrls.length, 0);
  assert.ok(env.server.requests.every((r) => r.bearer === null || r.bearer === "static-api-key"));
});

test("a refused token is reported without trying again", async (t) => {
  const env = await TestEnv.create(t);
  env.register({ token: "wrong" });
  const result = await (await env.session()).call("search_apps");
  assert.equal(result.isError, true);
  assert.match(result.text, /refused the configured token.*Replace "token" in the instances file/);
  assert.equal(env.server.count("GET", "/api/v1/applications"), 1);
  assert.equal(env.home.openedUrls.length, 0);
});

test("an expired token is reported with its end date", async (t) => {
  const env = await TestEnv.create(t);
  env.register({ token: env.server.dex.issueToken(-60) });
  const result = await (await env.session()).call("search_apps");
  assert.match(result.text, /The configured token expired at \d{4}-/);
});

test("a password sign-in stays in memory and is repeated when the session ends", async (t) => {
  const env = await TestEnv.create(t);
  env.register(PASSWORD_LOGIN);
  const session = await env.session();
  assert.match((await session.call("self_test")).text, /user: svc-bot:login/);
  await session.call("search_apps");
  assert.equal(env.server.count("POST", "/api/v1/session"), 1);
  env.server.revokePasswordSessions();
  assert.equal((await session.call("search_apps")).isError, false);
  assert.equal(env.server.count("POST", "/api/v1/session"), 2);
  assert.ok(!readdirSync(env.home.file()).includes("sessions"));
});

test("a wrong password is tried once, until it is corrected in the file", async (t) => {
  const env = await TestEnv.create(t);
  env.register({ ...PASSWORD_LOGIN, password: "wrong-horse" });
  const session = await env.session();
  for (const tool of ["search_apps", "self_test", "login"]) {
    const result = await session.call(tool);
    assert.equal(result.isError, true);
    assert.match(result.text, /will not be tried again until they are corrected in the instances file or argocd-mcp restarts/);
  }
  assert.equal(env.server.failedLogins, 1);

  env.register(PASSWORD_LOGIN);
  const result = await session.call("search_apps");
  assert.equal(result.isError, false, result.text);
  assert.match(result.text, /Instances file changed and was read again: dev/);
});

test("credentials never reach results, logs or the audit log", async (t) => {
  const env = await TestEnv.create(t);
  const { baseUrl } = env.server;
  env.home.writeInstances({
    instances: [
      { name: "sso", url: baseUrl },
      { name: "token", url: baseUrl, token: "static-api-key" },
      { name: "password", url: baseUrl, ...PASSWORD_LOGIN },
      { name: "refused", url: baseUrl, username: "svc-bot", password: "wrong-horse" },
    ],
  });
  const session = await env.session({ ARGOCD_MCP_LOG: "debug" });
  const output: string[] = [];
  for (const instance of ["sso", "token", "password", "refused"]) {
    for (const tool of ["login", "self_test", "get_app", "get_app_history", "list_instances"]) {
      output.push((await session.call(tool, { instance, app: "storefront" })).text);
    }
  }
  output.push(session.stderr, readFileSync(env.home.file("audit.log"), "utf8"));

  const [file] = readdirSync(env.home.file("sessions"));
  const saved = JSON.parse(readFileSync(env.home.file("sessions", file), "utf8")) as { idToken: string; refreshToken: string };
  const bearers = env.server.requests.map((r) => r.bearer).filter((token) => token !== null);
  const text = output.join("\n");
  for (const secret of ["correct-horse", "wrong-horse", "should-not-be-shown", saved.idToken, saved.refreshToken, ...bearers]) {
    assert.ok(!text.includes(secret), `leaked: ${secret.slice(0, 12)}…`);
  }
  assert.match(text, /"tool":"get_app","instance":"password"/);
});
