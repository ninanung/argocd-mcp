import type { LogLine, LogQuery, PodLogs } from "@/argocd-client.js";
import type { ResourceNode } from "@/argocd-model.js";
import { mapLimit } from "@/async.js";
import { ConnectionError, ToolError } from "@/errors.js";
import { formatDuration, MAX_OUTPUT_CHARS, parseDuration, textResult, toMillis } from "@/format.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { describeLogFailure } from "@/log-stream.js";
import { chooseContainers } from "@/pod-containers.js";
import type { ToolArgs } from "@/tool-args.js";
import { requireApp } from "@/tool-context.js";

const MAX_PODS = 20;
const PARALLEL_PODS = 5;
const SEARCH_WINDOW_SEC = 3_600;
const MIN_LOG_CHARS = 10_000;
const LEFT_OUT_NOTE_CHARS = 200;

export async function handleGetLogs(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const app = requireApp(ctx);
  const tail = args.integer("tail", 200, 2_000);
  const filter = args.string("filter");
  const since = readSince(args) ?? (filter ? SEARCH_WINDOW_SEC : undefined);
  const nodes = await ctx.client.getResourceTree(app, ctx.signal);
  const matching = selectPods(nodes, args.string("pod"), app);
  const pods = matching.slice(0, MAX_PODS);

  const container = args.string("container");
  const chosen = container ? null : await chooseContainers(ctx.client, app, pods, ctx.signal);
  const results = await mapLimit(pods, PARALLEL_PODS, (pod) => {
    const query: LogQuery = {
      podName: pod.name,
      namespace: pod.namespace,
      container: container ?? chosen?.get(pod.uid)?.name,
      sinceSeconds: since,
      // The server cuts to tailLines before it searches, so a search must read the whole time range.
      tailLines: filter ? undefined : tail,
      filter,
      previous: args.boolean("previous"),
    };
    return readPod(query, tail, app, ctx);
  });

  const lines = results.flatMap((r) => r.lines).sort((a, b) => toMillis(a.time) - toMillis(b.time)).slice(-tail);
  const received = results.reduce((sum, r) => sum + r.received, 0);
  const range = since ? ` from the last ${formatDuration(since)}` : "";
  const header = [
    `${lines.length} of ${received} ${filter ? `lines that match "${filter}"` : "lines read"}${range}, oldest first`,
    ...(matching.length > MAX_PODS ? [`Only the newest ${MAX_PODS} of ${matching.length} pods were read; pass "pod" to choose.`] : []),
    ...pods.map((pod, i) => {
      const choice = chosen?.get(pod.uid);
      const others = choice && choice.others.length > 0 ? ` (other containers: ${choice.others.join(", ")})` : "";
      const name = container ?? choice?.name;
      const problem = results[i].error ? `: ${results[i].error}` : "";
      return `[${i + 1}] ${pod.name}${name ? `, container ${name}${others}` : ""}, ${results[i].received} lines${problem}`;
    }),
  ];
  const budget = Math.max(MIN_LOG_CHARS, MAX_OUTPUT_CHARS - header.join("\n").length);
  return textResult([...header, ...formatLines(lines, pods, budget)]);
}

async function readPod(query: LogQuery, keep: number, app: string, { client, signal }: ToolContext): Promise<PodLogs> {
  try {
    const logs = await client.getPodLogs(app, query, keep, signal);
    if (!query.filter || logs.received > 0 || logs.error) return logs;
    // The search also hides the line in which Argo CD says that the log cannot be read.
    const probe = await client.getPodLogs(app, { ...query, filter: undefined, tailLines: 1 }, 1, signal);
    return { ...logs, error: probe.error };
  } catch (err) {
    if (err instanceof ConnectionError) return { lines: [], received: 0, error: describeLogFailure(err) };
    throw err;
  }
}

function selectPods(nodes: ResourceNode[], match: string | undefined, app: string): ResourceNode[] {
  const pods = nodes
    .filter((node) => node.kind === "Pod" && node.group === "")
    .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
  if (pods.length === 0) throw new ToolError(`${app} has no pods right now.`);
  const selected = match ? pods.filter((pod) => pod.name.includes(match)) : pods;
  if (selected.length > 0) return selected;
  throw new ToolError(`No pod name contains "${match}". Pods: ${pods.slice(0, MAX_PODS).map((pod) => pod.name).join(", ")}.`);
}

function readSince(args: ToolArgs): number | undefined {
  const text = args.string("since");
  if (!text) return undefined;
  const seconds = parseDuration(text);
  if (!seconds) throw new ToolError('"since" must be a duration such as 30m, 2h or 1d.');
  return seconds;
}

/** Keeps the newest lines when the text would be longer than `budget`. */
function formatLines(lines: LogLine[], pods: ResourceNode[], budget: number): string[] {
  const numbers = new Map(pods.map((pod, i) => [pod.name, i + 1]));
  const kept: string[] = [];
  let size = LEFT_OUT_NOTE_CHARS;
  for (const line of [...lines].reverse()) {
    const text = `${line.time} [${numbers.get(line.pod) ?? line.pod}] ${line.text}`;
    size += text.length + 1;
    if (size > budget) {
      kept.push(`(${lines.length - kept.length} older lines left out to keep the reply short; use filter, since or pod to narrow it)`);
      break;
    }
    kept.push(text);
  }
  return kept.reverse();
}
