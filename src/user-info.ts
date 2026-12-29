import { fetchJson } from "@/http.js";
import type { UserInfo } from "@/interfaces/user-info.js";
export type { UserInfo } from "@/interfaces/user-info.js";

/** Null when Argo CD does not accept the token. It answers 200 in both cases. */
export async function fetchUserInfo(baseUrl: string, token: string, signal?: AbortSignal): Promise<UserInfo | null> {
  const info = (await fetchJson(`${baseUrl}/api/v1/session/userinfo`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  })) as Partial<UserInfo> & { loggedIn?: boolean };
  if (info.loggedIn !== true) return null;
  return { username: info.username ?? "unknown user", groups: info.groups ?? [] };
}
