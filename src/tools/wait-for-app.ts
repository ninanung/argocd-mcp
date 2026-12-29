import { describeBlocked, describeFailures, describeHealth, describeOperation } from "@/app-outcome.js";
import { isSettled, readAppState } from "@/app-state.js";
import { textResult } from "@/format.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { poll } from "@/poll.js";
import type { ToolArgs } from "@/tool-args.js";
import { requireApp } from "@/tool-context.js";

/** Below the 60 seconds after which many MCP clients give up on a call. */
const DEFAULT_SEC = 50;
const MAX_SEC = 600;
const LONG_WAIT_SEC = 120;

export async function handleWaitForApp(args: ToolArgs, ctx: ToolContext): Promise<ToolResult> {
  const name = requireApp(ctx);
  const seconds = args.integer("timeout", DEFAULT_SEC, MAX_SEC);
  const waitUntil = Date.now() + seconds * 1000;
  const { state, done, error } = await poll({
    read: (signal) => readAppState(ctx.client, name, signal, { waitUntil }),
    isDone: (now, previous) => now.operation === "blocked" || (now.operation !== "running" && isSettled(now, previous)),
    intervalMs: seconds > LONG_WAIT_SEC ? 5_000 : 2_000,
    timeoutMs: seconds * 1000,
    signal: ctx.signal,
  });
  if (!state) throw error ?? new Error("nothing was read");
  const { operation } = state.app;
  return textResult([
    ...(done ? [] : [`${name} did not come to rest within ${seconds}s.`]),
    `last operation: ${operation ? describeOperation(operation) : "none"}`,
    ...(operation && state.operation === "failed" ? describeFailures(operation) : []),
    ...(operation && state.operation === "blocked" ? [describeBlocked(operation)] : []),
    ...(state.operation === "running" ? [] : await describeHealth(state, ctx)),
    ...(error ? [`This may be out of date, because the last reading failed: ${error.message}`] : []),
  ]);
}
