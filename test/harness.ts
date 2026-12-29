// Runs the built server over stdio the way an MCP client does, with a throwaway home directory
// and a stand-in browser that completes (or ignores) the login page.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MockArgocd } from "./mock-argocd.ts";

export const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

export type BrowserMode = "login" | "ignore" | "fail";

export interface ToolText {
  text: string;
  isError: boolean;
}

export class TestHome {
  readonly dir = mkdtempSync(path.join(tmpdir(), "argocd-mcp-test-"));
  readonly bin = path.join(this.dir, "bin");

  constructor() {
    mkdirSync(this.bin);
    mkdirSync(path.join(this.dir, ".argocd-mcp"), { mode: 0o700 });
    this.setBrowser("login");
  }

  get openedUrls(): string[] {
    try {
      return readFileSync(path.join(this.dir, "opened.log"), "utf8").split("\n").filter(Boolean);
    } catch {
      return [];
    }
  }

  setBrowser(mode: BrowserMode): void {
    const log = JSON.stringify(path.join(this.dir, "opened.log"));
    const script = [
      `#!${process.execPath}`,
      `const url = process.argv[process.argv.length - 1];`,
      `require("fs").appendFileSync(${log}, url + "\\n");`,
      mode === "login" ? `fetch(url).then((r) => r.text()).catch(() => {});` : "",
      mode === "fail" ? `process.exit(1);` : "",
    ].join("\n");
    for (const name of ["open", "xdg-open"]) {
      const file = path.join(this.bin, name);
      writeFileSync(file, script);
      chmodSync(file, 0o755);
    }
  }

  writeInstances(config: unknown): void {
    writeFileSync(this.file("instances.json"), typeof config === "string" ? config : JSON.stringify(config), { mode: 0o600 });
  }

  file(...parts: string[]): string {
    return path.join(this.dir, ".argocd-mcp", ...parts);
  }

  env(extra: Record<string, string> = {}): Record<string, string> {
    return { HOME: this.dir, USERPROFILE: this.dir, PATH: `${this.bin}${path.delimiter}${process.env.PATH ?? ""}`, ...extra };
  }

  cleanup(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

export class McpSession {
  private readonly client = new Client({ name: "argocd-mcp-test", version: "0.0.0" });
  private readonly transport: StdioClientTransport;
  stderr = "";

  constructor(home: TestHome, env: Record<string, string> = {}) {
    this.transport = new StdioClientTransport({ command: process.execPath, args: [CLI], env: home.env(env), stderr: "pipe" });
    this.transport.stderr?.on("data", (chunk: Buffer) => {
      this.stderr += chunk.toString();
    });
  }

  get pid(): number | null {
    return this.transport.pid;
  }

  async start(): Promise<this> {
    await this.client.connect(this.transport);
    return this;
  }

  async tools(): Promise<Awaited<ReturnType<Client["listTools"]>>["tools"]> {
    return (await this.client.listTools()).tools;
  }

  async call(name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<ToolText> {
    const result = await this.client.callTool({ name, arguments: args }, undefined, { timeout: 60_000, signal });
    const content = result.content as { type: string; text?: string }[];
    return { text: content.map((c) => c.text ?? "").join("\n"), isError: result.isError === true };
  }

  async stop(): Promise<void> {
    await this.client.close();
  }
}

/** A fake server and a throwaway home for one test. Everything is stopped when the test ends. */
export class TestEnv {
  readonly server: MockArgocd;
  readonly home = new TestHome();
  private readonly sessions: McpSession[] = [];

  private constructor(basePath?: string) {
    this.server = new MockArgocd(basePath);
  }

  static async create(t: TestContext, basePath?: string): Promise<TestEnv> {
    const env = new TestEnv(basePath);
    await env.server.start();
    t.after(async () => {
      await Promise.all(env.sessions.map((session) => session.stop()));
      await env.server.stop();
      env.home.cleanup();
    });
    return env;
  }

  /** Registers the fake server as the only instance. Without credentials it uses SSO. */
  register(settings: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): void {
    this.home.writeInstances({ instances: [{ name: "dev", url: this.server.baseUrl, ...settings }], ...extra });
  }

  async session(env: Record<string, string> = {}): Promise<McpSession> {
    const session = new McpSession(this.home, env);
    this.sessions.push(session);
    return session.start();
  }
}

export async function until(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("the expected state was not reached in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
