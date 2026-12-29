import * as http from "node:http";
import type { LoginCallback } from "@/interfaces/callback-server.js";

const PORT = 8085;
const CALLBACK_PATH = "/auth/callback";

// Dex accepts only this address for the CLI client, so the port cannot be changed.
export const REDIRECT_URI = `http://localhost:${PORT}${CALLBACK_PATH}`;

export class CallbackServer {
  private readonly servers: http.Server[] = [];
  private expectedState: string | null = null;
  private onCallback: (callback: LoginCallback) => void = () => undefined;

  /** Returns null while another program uses the port. */
  static async open(): Promise<CallbackServer | null> {
    const server = new CallbackServer();
    for (const host of ["127.0.0.1", "::1"]) {
      try {
        server.servers.push(await server.listen(host));
      } catch (err) {
        const { code } = err as NodeJS.ErrnoException;
        if (code === "EADDRINUSE") {
          server.close();
          return null;
        }
        // IPv6 loopback may be switched off; IPv4 alone is enough then.
        if (host === "127.0.0.1") throw err;
      }
    }
    return server;
  }

  /** Resolves with null when nobody finishes the sign-in in time. */
  async waitForLogin(state: string, timeoutMs: number): Promise<LoginCallback | null> {
    this.expectedState = state;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise<LoginCallback | null>((resolve) => {
        this.onCallback = resolve;
        timer = setTimeout(() => resolve(null), timeoutMs);
      });
    } finally {
      clearTimeout(timer);
      this.expectedState = null;
    }
  }

  close(): void {
    for (const server of this.servers) {
      server.close();
      server.closeAllConnections();
    }
  }

  private listen(host: string): Promise<http.Server> {
    const server = http.createServer((req, res) => this.handle(req, res));
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(PORT, host, () => {
        server.off("error", reject);
        resolve(server);
      });
    });
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = new URL(req.url ?? "/", REDIRECT_URI);
    if (req.method !== "GET" || url.pathname !== CALLBACK_PATH) {
      res.writeHead(404, { Connection: "close" }).end();
      return;
    }
    if (!this.expectedState || url.searchParams.get("state") !== this.expectedState) {
      void sendPage(res, 400, "This sign-in page is out of date. Use the newest one.");
      return;
    }
    this.expectedState = null;
    this.onCallback({
      params: url.searchParams,
      respond: (ok, message) => sendPage(res, ok ? 200 : 400, message),
    });
  }
}

function sendPage(res: http.ServerResponse, status: number, message: string): Promise<void> {
  // The tab may have been closed while the code was being exchanged.
  if (res.destroyed) return Promise.resolve();
  const text = message.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>argocd-mcp</title><body style="font:16px system-ui;margin:4rem"><p>${text}</p></body></html>`;
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
  return new Promise((resolve) => {
    res.once("close", resolve);
    res.end(html);
  });
}
