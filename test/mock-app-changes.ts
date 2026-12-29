// The requests that change an app. Paths, checks, codes and texts were taken from a local Argo CD v3.0.
import type http from "node:http";
import type { AppFixture } from "./fixtures.ts";
import type { AppApiState, AppRequest } from "./mock-app-api.ts";
import { sendJson } from "./mock-http.ts";
import type { Json } from "./mock-http.ts";

export interface Refusal {
  status: number;
  code: number;
  message: string;
}

export interface SyncRequest {
  revision?: string;
  prune?: boolean;
  infos?: { name: string; value: string }[];
}

/** Each change answers with null when it was accepted. */
export interface AppControl {
  windows: Json;
  refresh(): void;
  sync(request: SyncRequest): Refusal | null;
  rollback(id: number): Refusal | null;
  terminate(): Refusal | null;
  runAction(name: string, action: string): Refusal | null;
}

export function handleChange(state: AppApiState, res: http.ServerResponse, fixture: AppFixture, part: string, request: AppRequest): void {
  const { control } = fixture;
  if (!control) throw new Error("this app of the fixtures can only be read");
  if (part === "/resource/actions/v2" && /^v3\.0\./.test(state.version)) {
    res.writeHead(404, { "Content-Type": "text/plain" }).end("Not Found");
    return;
  }
  const refusal = carryOut(state, control, fixture, part, request);
  if (refusal) return sendJson(res, refusal.status, { error: refusal.message, code: refusal.code, message: refusal.message });
  sendJson(res, 200, part === "/sync" || part === "/rollback" ? fixture.app : {});
}

function carryOut(state: AppApiState, control: AppControl, { app }: AppFixture, part: string, { method, query, body }: AppRequest): Refusal | null {
  const isAction = part.startsWith("/resource/actions");
  if (state.forbidden.has(isAction ? "action" : "sync")) {
    const { project } = app.spec as { project: string };
    const { name } = app.metadata as { name: string };
    return { status: 403, code: 7, message: isAction ? "permission denied" : `permission denied: applications, sync, ${project}/${name}, sub: ci-bot` };
  }
  if (method === "DELETE" && part === "/operation") return control.terminate();
  const content = JSON.parse(body) as unknown;
  switch (part) {
    case "/sync":
      return control.sync(content as SyncRequest);
    case "/rollback":
      return control.rollback((content as { id: number }).id);
    case "/resource/actions":
      return control.runAction(query.get("resourceName") ?? "", content as string);
    case "/resource/actions/v2": {
      const { resourceName, action } = content as { resourceName: string; action: string };
      return control.runAction(resourceName, action);
    }
    default:
      return { status: 404, code: 5, message: "Not Found" };
  }
}
