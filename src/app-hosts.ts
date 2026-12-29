import type { ArgocdClient } from "@/argocd-client.js";
import type { Application, ManagedResource } from "@/argocd-model.js";
import { mapLimit } from "@/async.js";
import { getHost } from "@/client-registry.js";
import { ApiError } from "@/errors.js";
import type { RouteLookup } from "@/interfaces/app-hosts.js";
export type { RouteLookup } from "@/interfaces/app-hosts.js";

const ISTIO_ROUTE = { group: "networking.istio.io", kind: "VirtualService" };
const MAX_LOOKUPS = 500;
const PARALLEL_LOOKUPS = 8;

/** Hosts in the Istio routes of an app. Argo CD does not list them as addresses. Null when they cannot be read now. */
export async function getRouteHosts(client: ArgocdClient, app: Application, signal: AbortSignal): Promise<string[] | null> {
  if (!hasIstioRoute(app)) return [];
  try {
    const routes = await client.getManagedResources(app.name, signal, ISTIO_ROUTE);
    return [...new Set(routes.flatMap(readHosts))];
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}

/** The same for many apps, one request for each app that has such a route. */
export async function lookUpRouteHosts(client: ArgocdClient, apps: Application[], signal: AbortSignal): Promise<RouteLookup> {
  const routed = apps.filter(hasIstioRoute);
  if (routed.length > MAX_LOOKUPS) {
    const gap = `Istio routes were not searched, because ${routed.length} apps have them. Pass project to search fewer apps.`;
    return { hosts: new Map(), gap };
  }
  const hosts = new Map<string, string[]>();
  const unread: string[] = [];
  await mapLimit(routed, PARALLEL_LOOKUPS, async (app) => {
    const found = await getRouteHosts(client, app, signal);
    if (found) hosts.set(app.name, found);
    else unread.push(app.name);
  });
  const gap = unread.length > 0 ? `The Istio routes of these apps could not be read, so one of them may be missing here: ${unread.sort().join(", ")}.` : null;
  return { hosts, gap };
}

/** Host of `https://shop.example.com/cart` or `shop.example.com`; null for other text, such as `1.5.0`. */
export function toHostName(text: string): string | null {
  const host = getHost(text)?.replace(/:\d+$/, "");
  return host && /\.[a-z][a-z0-9-]*$/.test(host) ? host : null;
}

/** `*.example.com` stands for every host below example.com. */
export function servesHost(addresses: string[], host: string): boolean {
  return addresses.some((address) => {
    const known = toHostName(address);
    return known === host || (known?.startsWith("*.") && host.endsWith(known.slice(1)));
  });
}

function hasIstioRoute(app: Application): boolean {
  return app.resources.some((r) => r.group === ISTIO_ROUTE.group && r.kind === ISTIO_ROUTE.kind);
}

function readHosts({ live, desired }: ManagedResource): string[] {
  const route = (live ?? desired) as { spec?: { hosts?: string[] } } | null;
  return route?.spec?.hosts ?? [];
}
