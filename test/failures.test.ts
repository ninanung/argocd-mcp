import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { CallbackServer } from "../dist/auth/callback-server.js";
import { CLI, TestEnv, until } from "./harness.ts";

const TOKEN = { token: "static-api-key" };

async function listen(t: TestContext, handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return `http://localhost:${(server.address() as AddressInfo).port}`;
}

test("without an instances file the tools explain how to create one", async (t) => {
  const env = await TestEnv.create(t);
  const session = await env.session();
  const missing = await session.call("list_instances");
  assert.equal(missing.isError, true);
  assert.match(missing.text, /No Argo CD instance is registered yet\. Create .*instances\.json like this:\n\{"default"/);
  env.register(TOKEN);
  assert.equal((await session.call("search_apps")).isError, false);
});

test("mistakes in the instances file are named without quoting it", async (t) => {
  const env = await TestEnv.create(t);
  const session = await env.session();
  const cases: [unknown, RegExp][] = [
    ['{"instances": [{"token": "secret-value"', /is not valid JSON/],
    [{ instances: [] }, /has no instances/],
    [{ instances: [{ name: "dev" }] }, /instance #1: "url" is required/],
    [{ instances: [{ url: "https://a.example.com", tls_skip_verify: true }] }, /unknown field tls_skip_verify/],
    [{ instances: [{ url: "http://a.example.com" }] }, /must start with https/],
    [{ instances: [{ url: "https://a.example.com", username: "bot" }] }, /must be set together/],
    [{ instances: [{ name: "a", url: "https://a.example.com" }, { name: "A", url: "https://b.example.com" }] }, /used twice/],
    [{ default: "x", instances: [{ name: "a", url: "https://a.example.com" }] }, /"default" must be one of: a/],
  ];
  for (const [config, expected] of cases) {
    env.home.writeInstances(config);
    const result = await session.call("list_instances");
    assert.match(result.text, expected);
    assert.doesNotMatch(result.text, /secret-value/);
  }
});

test("the short form of the file and the environment variables work", async (t) => {
  const env = await TestEnv.create(t);
  const file = env.home.file("other.json");
  writeFileSync(file, JSON.stringify([{ url: env.server.baseUrl, ...TOKEN }]), { mode: 0o644 });
  const session = await env.session({ ARGOCD_INSTANCES_FILE: "~/.argocd-mcp/other.json", ARGOCD_MCP_AUDIT_LOG: "off" });
  const result = await session.call("list_instances");
  assert.match(result.text, /other\.json\n- localhost \[active, default\]/);
  await until(() => session.stderr.includes(`chmod 600 ${file}`));
  assert.ok(!readdirSync(env.home.file()).includes("audit.log"));
});

test("the audit log can be kept in another place under the home directory", async (t) => {
  const env = await TestEnv.create(t);
  env.register(TOKEN);
  const session = await env.session({ ARGOCD_MCP_AUDIT_LOG: "~/logs/argocd.log" });
  await session.call("list_instances");
  assert.match(readFileSync(env.home.file("../logs/argocd.log"), "utf8"), /"tool":"list_instances"/);
  assert.ok(!existsSync("~"));
});

test("a broken change of the instances file keeps the previous settings", async (t) => {
  const env = await TestEnv.create(t);
  env.register(TOKEN);
  const session = await env.session();
  await session.call("search_apps");
  env.home.writeInstances("{");
  const result = await session.call("search_apps");
  assert.equal(result.isError, false, result.text);
  assert.match(result.text, /Warning: the changed instances file was not applied/);
});

test("connection problems and unexpected replies say what to check", async (t) => {
  const env = await TestEnv.create(t);
  env.register(TOKEN);
  const session = await env.session();
  env.server.forcedStatus = { status: 200, body: "<html>maintenance</html>", contentType: "text/html" };
  assert.match((await session.call("search_apps")).text, /did not answer with JSON \(text\/html\)/);
  env.server.forcedStatus = { status: 503, body: "<html>busy</html>", contentType: "text/html" };
  assert.match((await session.call("search_apps")).text, /HTTP 503: the reply was an HTML page/);
  env.server.forcedStatus = { status: 500, body: JSON.stringify({ message: "cluster is unreachable" }) };
  assert.match((await session.call("get_app", { app: "storefront" })).text, /HTTP 500: cluster is unreachable/);
  env.server.forcedStatus = { status: 401, body: JSON.stringify({ message: "Unauthorized" }) };
  assert.match((await session.call("get_app", { app: "storefront" })).text, /the destination cluster refused the request/);

  await env.server.stop();
  const refused = await session.call("search_apps");
  assert.equal(refused.isError, true);
  assert.match(refused.text, /Cannot connect to http:\/\/localhost:\d+ \(ECONNREFUSED\).*VPN/);
  env.home.writeInstances({ instances: [{ name: "dev", url: "http://localhost:6000", ...TOKEN }] });
  assert.match((await session.call("search_apps")).text, /Cannot connect to http:\/\/localhost:6000 \(bad port\)/);
});

test("a redirect is reported and the token stays with the configured server", async (t) => {
  const env = await TestEnv.create(t);
  let visits = 0;
  const elsewhere = await listen(t, (_req, res) => {
    visits++;
    res.end("{}");
  });
  const redirecting = await listen(t, (_req, res) => {
    res.writeHead(302, { Location: `${elsewhere}/login` }).end();
  });
  env.home.writeInstances({ instances: [{ name: "dev", url: redirecting, ...TOKEN }] });
  const result = await (await env.session()).call("search_apps");
  assert.equal(result.isError, true);
  assert.match(result.text, /redirected to .*\/login\. Redirects are not followed/);
  assert.equal(visits, 0);
});

test("a server below a path works", async (t) => {
  const env = await TestEnv.create(t, "/argocd");
  env.register(TOKEN);
  const result = await (await env.session()).call("get_app", { app: "storefront" });
  assert.match(result.text, /web: http:\/\/localhost:\d+\/argocd\/applications\/argocd\/storefront/);
});

test("the process ends with its client, even while a sign-in page is open", async (t) => {
  const env = await TestEnv.create(t);
  env.register();
  env.home.setBrowser("ignore");
  const child = spawn(process.execPath, [CLI], { env: env.home.env(), stdio: ["pipe", "ignore", "ignore"] });
  t.after(() => child.kill());
  const send = (message: Record<string, unknown>): void => void child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/call", params: { name: "search_apps", arguments: {} } });
  await until(() => env.home.openedUrls.length === 1);

  const exited = once(child, "exit", { signal: AbortSignal.timeout(5_000) });
  child.stdin.end();
  assert.deepEqual(await exited, [0, null]);
  const callback = await CallbackServer.open();
  assert.ok(callback, "port 8085 is free again");
  callback.close();
});
