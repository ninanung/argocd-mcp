// In-process stand-in for an Argo CD v3.0 server with its bundled Dex. Copied from the real sources:
//  - writes without a JSON content type are answered with 415
//  - userinfo answers 200 even without a valid session
//  - settings tell the namespace of Argo CD only to signed-in users
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createFixtures } from "./fixtures.ts";
import { CONTROLLER_NAMESPACE, handleAppApi } from "./mock-app-api.ts";
import type { AppApiState } from "./mock-app-api.ts";
import { MockDex } from "./mock-dex.ts";
import { readBody, readToken, sendJson, signToken } from "./mock-http.ts";
import type { Json } from "./mock-http.ts";

export interface RecordedRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  bearer: string | null;
  contentType: string | null;
  body: string;
}

type Session = { ok: true; user: string; iss: string } | { ok: false; message: string };

const PASSWORD_USER = { username: "svc-bot", password: "correct-horse" };

export class MockArgocd implements AppApiState {
  readonly dex = new MockDex();
  version = "v3.0.0+abcdef0";
  sessionTtlSec = 24 * 3600;
  sso: "dex" | "none" = "dex";
  /** Forces this status on every authenticated API call. */
  forcedStatus: { status: number; body: string; contentType?: string } | null = null;
  apps = createFixtures();
  denied = new Set<string>();
  deniedLogs = new Set<string>();
  uncompared = new Set<string>();
  gonePods = new Set<string>();
  brokenPods = new Set<string>();
  forbidden = new Set<string>(["override"]);
  /** Breaks the connection of requests that change an app, before or after they were carried out. */
  lostAnswers: "before" | "after" | null = null;
  /** Runs when such a request arrives, for what happens between the last look of a tool and its request. */
  onChange: () => void = () => {};
  apiKeys = new Set<string>(["static-api-key"]);
  requests: RecordedRequest[] = [];
  failedLogins = 0;
  baseUrl = "";

  private server: http.Server;
  private basePath: string;
  private sessionKey = randomUUID();

  constructor(basePath = "") {
    this.basePath = basePath;
    this.server = http.createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end(String(err));
      });
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const { port } = this.server.address() as AddressInfo;
    this.baseUrl = `http://localhost:${port}${this.basePath}`;
    this.dex.issuer = `${this.baseUrl}/api/dex`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** Argo CD forgets the sign-ins with a password, for example after its secret key changed. */
  revokePasswordSessions(): void {
    this.sessionKey = randomUUID();
  }

  count(method: string, pathPart: string): number {
    return this.requests.filter((r) => r.method === method && r.path.includes(pathPart)).length;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method ?? "";
    const { pathname, searchParams: query } = new URL(req.url ?? "/", this.baseUrl);
    if (!pathname.startsWith(this.basePath)) return sendJson(res, 404, { error: "not found" });
    const path = pathname.slice(this.basePath.length);
    const auth = req.headers.authorization ?? "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : null;
    const contentType = req.headers["content-type"] ?? null;
    const record = { method, path, query, bearer, contentType, body: "" };
    this.requests.push(record);
    const body = await readBody(req);
    record.body = body;

    if (path.startsWith("/api/dex/")) return this.dex.handle(method, res, path, query, body);
    if (method !== "GET" && contentType !== "application/json") {
      res.writeHead(415, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Invalid content type\n");
      return;
    }
    if (path === "/api/version") return sendJson(res, 200, { Version: this.version });
    if (path === "/api/v1/session" && method === "POST") return this.handleSession(res, body);

    const session = this.checkToken(bearer);
    if (path === "/api/v1/settings") return sendJson(res, 200, this.settings(session.ok));
    if (path === "/api/v1/session/userinfo") {
      return sendJson(res, 200, session.ok ? { loggedIn: true, username: session.user, iss: session.iss, groups: ["developers"] } : {});
    }
    if (!session.ok) return sendJson(res, 401, { error: session.message, code: 16, message: session.message });
    if (this.forcedStatus) {
      res.writeHead(this.forcedStatus.status, { "Content-Type": this.forcedStatus.contentType ?? "application/json" });
      res.end(this.forcedStatus.body);
      return;
    }
    const request = { method, path, query, body };
    if (method === "GET") return handleAppApi(this, res, request);
    this.onChange();
    if (!this.lostAnswers) return handleAppApi(this, res, request);
    if (this.lostAnswers === "after") handleAppApi(this, new http.ServerResponse(req), request);
    res.destroy();
  }

  private checkToken(token: string | null): Session {
    if (token && this.apiKeys.has(token)) return { ok: true, user: "ci-bot", iss: "argocd" };
    if (!token?.split(".")[2]) return { ok: false, message: "no session information" };
    const claims = readToken(token, [this.dex.signingKey, this.sessionKey]);
    if (!claims) return { ok: false, message: "invalid session: failed to verify the token" };
    if ((claims.exp as number) * 1000 <= Date.now()) return { ok: false, message: "invalid session: token is expired" };
    return { ok: true, user: (claims.email ?? claims.sub) as string, iss: claims.iss as string };
  }

  private settings(signedIn: boolean): Json {
    return {
      url: this.baseUrl,
      appLabelKey: "app.kubernetes.io/instance",
      ...(this.sso === "dex" ? { dexConfig: { connectors: [{ name: "GitHub", type: "github" }] } } : {}),
      ...(signedIn ? { controllerNamespace: CONTROLLER_NAMESPACE } : {}),
    };
  }

  private handleSession(res: http.ServerResponse, body: string): void {
    const { username, password } = JSON.parse(body) as { username?: string; password?: string };
    if (username !== PASSWORD_USER.username || password !== PASSWORD_USER.password) {
      this.failedLogins++;
      return sendJson(res, 401, { error: "Invalid username or password", code: 16, message: "Invalid username or password" });
    }
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: "argocd", sub: `${username}:login`, iat: now, exp: now + this.sessionTtlSec, jti: randomUUID() };
    sendJson(res, 200, { token: signToken(this.sessionKey, claims) });
  }
}
