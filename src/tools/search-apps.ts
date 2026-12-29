import { lookUpRouteHosts, servesHost, toHostName } from "@/app-hosts.js";
import type { Application } from "@/argocd-model.js";
import type { ClientRegistry } from "@/client-registry.js";
import { textResult } from "@/format.js";
import { suggestClosest } from "@/fuzzy-match.js";
import type { SearchCandidate, SearchWord } from "@/interfaces/search-apps.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import type { ToolArgs } from "@/tool-args.js";

const MAX_IMAGES = 5;

export async function handleSearchApps(args: ToolArgs, { client, registry, signal }: ToolContext): Promise<ToolResult> {
  const query = args.string("query");
  const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean).map((text) => ({ text, host: toHostName(text) }));
  const hosts = words.map((word) => word.host).filter((host) => host !== null);
  const limit = args.integer("limit", 50, 500);
  const filters: [string | undefined, (app: Application) => string][] = [
    [args.string("project"), (app) => app.project],
    [args.string("sync_status"), (app) => app.sync.status],
    [args.string("health_status"), (app) => app.health.status],
  ];

  const apps = await client.listApplications(signal, hosts.length > 0);
  if (apps.length === 0) {
    return textResult("Your account cannot see any app on this instance. Ask the Argo CD administrators for access to a project.");
  }
  const selected = apps.filter((app) => filters.every(([wanted, read]) => !wanted || read(app).toLowerCase() === wanted.toLowerCase()));
  const routes = hosts.length > 0 ? await lookUpRouteHosts(client, selected, signal) : null;
  const candidates = selected.map((app) => ({
    app,
    aliases: registry.getAliases(app.name),
    addresses: [...app.urls, ...(routes?.hosts.get(app.name) ?? [])],
  }));
  const served = hosts.filter((host) => candidates.some(({ addresses }) => servesHost(addresses, host)));
  const found = candidates
    .map((candidate) => ({ candidate, rank: getRank(candidate, words, served) }))
    .filter(({ rank }) => rank !== null)
    .sort((a, b) => Number(a.rank) - Number(b.rank) || a.candidate.app.name.localeCompare(b.candidate.app.name))
    .map(({ candidate }) => candidate);

  const gaps = routes?.gap ? [routes.gap] : [];
  if (found.length === 0) {
    const filtered = filters.some(([wanted]) => wanted);
    return textResult([...describeNoMatch(query, hosts, filtered, apps, registry), ...gaps]);
  }
  const lines = found.slice(0, limit).map(describeApp);
  if (found.length > limit) lines.push(`… ${found.length - limit} more; raise limit or add filters.`);
  return textResult([`${found.length} of ${apps.length} apps match.`, ...lines, ...describeSharedHosts(served, found), ...gaps]);
}

/** Lower is closer; null when a word is found nowhere. A host that some app serves matches only the apps that serve it. */
function getRank({ app, aliases, addresses }: SearchCandidate, words: SearchWord[], served: string[]): number | null {
  const names = [app.name.toLowerCase(), ...aliases];
  const details = [app.project, app.destinationNamespace, ...app.images, ...addresses]
    .concat(app.sources.flatMap((source) => [source.repoUrl, source.path, source.chart]))
    .join("\n")
    .toLowerCase();
  const isExact = ({ text, host }: SearchWord): boolean =>
    names.includes(text) || (host !== null && (names.includes(host) || servesHost(addresses, host)));
  const isInNames = ({ text }: SearchWord): boolean => names.some((name) => name.includes(text));
  const isFound = (word: SearchWord): boolean => {
    if (isExact(word)) return true;
    if (word.host !== null && served.includes(word.host)) return false;
    return isInNames(word) || details.includes(word.text);
  };
  if (!words.every(isFound)) return null;
  if (words.every(isExact)) return 0;
  return words.every(isInNames) ? 1 : 2;
}

function describeApp({ app, aliases, addresses }: SearchCandidate): string {
  const images = leaveOutSidecars(app.images);
  const shown = images.slice(0, MAX_IMAGES).join(", ");
  const details = [
    images.length > 0 ? `images: ${shown}${images.length > MAX_IMAGES ? ` and ${images.length - MAX_IMAGES} more` : ""}` : "",
    addresses.length > 0 ? `addresses: ${addresses.join(", ")}` : "",
    aliases.length > 0 ? `aliases: ${aliases.join(", ")}` : "",
  ].filter(Boolean);
  const summary = `- ${app.name}: ${app.health.status}, ${app.sync.status}, auto-sync ${app.autoSync ? "on" : "off"}, project ${app.project}, namespace ${app.destinationNamespace || "none"}`;
  return [summary, ...details.map((detail) => `    ${detail}`)].join("\n");
}

/** Istio adds its proxy to every pod, so that image tells nothing about an app that has others. */
function leaveOutSidecars(images: string[]): string[] {
  const own = images.filter((image) => !/(^|\/)proxyv2[:@]/.test(image));
  return own.length > 0 ? own : images;
}

function describeSharedHosts(served: string[], found: SearchCandidate[]): string[] {
  return served
    .filter((host) => found.filter(({ addresses }) => servesHost(addresses, host)).length > 1)
    .map((host) => `Several apps serve ${host}; the path decides which one answers. Their Ingress or VirtualService has the rules (get_resource).`);
}

function describeNoMatch(query: string | undefined, hosts: string[], filtered: boolean, apps: Application[], registry: ClientRegistry): string[] {
  if (!query) return [`None of the ${apps.length} apps match these filters.`];
  const lines = [`None of the ${apps.length} apps match "${query}"${filtered ? " and these filters" : ""}.`];
  const similar = suggestClosest(query, apps.map((app) => app.name));
  if (similar.length > 0) lines.push(`Similar names: ${similar.join(", ")}.`);
  if (hosts.length > 0) {
    lines.push(
      `Neither the addresses in Argo CD nor the Istio routes of these apps have ${hosts.join(" or ")}. If you know which app serves it, add "aliases": {"${hosts[0]}": "<app name>"} to ${registry.getFilePath()}.`
    );
  }
  return lines;
}
