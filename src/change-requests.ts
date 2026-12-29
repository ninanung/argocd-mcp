import { appPath, resourceQuery } from "@/api-paths.js";
import { OPERATION_MARKER } from "@/argocd-model.js";
import type { ChangeRequest, ResourceRef } from "@/interfaces/argocd-client.js";
import type { RolloutAction, SyncRequest } from "@/interfaces/change-requests.js";
export type { RolloutAction, SyncRequest } from "@/interfaces/change-requests.js";

/** Without revisions Argo CD deploys whatever is the newest commit when the request arrives. */
export function syncRequest(app: string, { revisions, prune, marker }: SyncRequest): ChangeRequest {
  const pinned =
    revisions.length > 1 ? { revisions, sourcePositions: revisions.map((_, i) => i + 1) } : revisions.length === 1 ? { revision: revisions[0] } : {};
  const infos = [{ name: OPERATION_MARKER, value: marker }];
  return { method: "POST", path: appPath(app, "sync"), body: { name: app, ...pinned, prune, infos } };
}

export function rollbackRequest(app: string, historyId: number): ChangeRequest {
  return { method: "POST", path: appPath(app, "rollback"), body: { name: app, id: historyId, prune: false } };
}

export function terminateRequest(app: string): ChangeRequest {
  return { method: "DELETE", path: appPath(app, "operation") };
}

export function rolloutActionRequest(app: string, rollout: ResourceRef, action: RolloutAction, serverVersion: string): ChangeRequest {
  const query = resourceQuery(rollout);
  if (hasActionsV2(serverVersion)) {
    return { method: "POST", path: appPath(app, "resource/actions/v2"), body: { name: app, ...query, action } };
  }
  return { method: "POST", path: appPath(app, "resource/actions"), query, body: action };
}

/** Since v3.1. A version that cannot be read belongs to a build that is newer than the last release. */
function hasActionsV2(serverVersion: string): boolean {
  const [, major, minor] = serverVersion.match(/^v?(\d+)\.(\d+)/) ?? [];
  if (major === undefined) return true;
  return Number(major) > 3 || (Number(major) === 3 && Number(minor) >= 1);
}
