import type { Query, ResourceRef } from "@/interfaces/argocd-client.js";

export function apiUrl(baseUrl: string, path: string, query: Query = {}): string {
  const url = new URL(`${baseUrl}/api/v1${path}`);
  for (const [key, values] of Object.entries(query)) {
    for (const value of Array.isArray(values) ? values : [values]) {
      if (value !== undefined && value !== "") url.searchParams.append(key, String(value));
    }
  }
  return url.toString();
}

/** Below `/api/v1`. */
export function appPath(app: string, rest?: string): string {
  return `/applications/${encodeURIComponent(app)}${rest ? `/${rest}` : ""}`;
}

export function resourceQuery(ref: ResourceRef): Record<string, string> {
  return { namespace: ref.namespace, resourceName: ref.name, version: ref.version, group: ref.group, kind: ref.kind };
}
