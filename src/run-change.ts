import { createHash } from "node:crypto";
import { readAppState } from "@/app-state.js";
import type { AppState } from "@/app-state.js";
import type { Application } from "@/argocd-model.js";
import { ApiError, AuthError, ConnectionError, ToolError } from "@/errors.js";
import { textResult } from "@/format.js";
import type { ChangePlan, ChangeReport, PlanMaker, SentChange } from "@/interfaces/run-change.js";
export type { ChangePlan, ChangeReport, PlanMaker } from "@/interfaces/run-change.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import { poll } from "@/poll.js";
import type { ToolArgs } from "@/tool-args.js";
import { requireApp } from "@/tool-context.js";

/** Clients built on the TypeScript SDK give up on a call after 60 seconds by default. */
const CALL_MS = 50_000;
const VISIBLE_WITHIN_MS = 10_000;

/** Apps for which a request is on its way. Without this, two equal calls at once could promote two steps. */
const inProgress = new Set<string>();

/**
 * Every change takes two calls. The first one shows what would happen and gives a code for it. The second one brings
 * the code, and is refused when the state is no longer the one that was shown.
 */
export async function runChange(args: ToolArgs, ctx: ToolContext, makePlan: PlanMaker): Promise<ToolResult> {
  const giveUpAt = Date.now() + CALL_MS;
  const confirm = args.string("confirm");
  if (!confirm) {
    const plan = await makePlan(await openApp(args, ctx), false);
    return textResult(typeof plan === "string" ? plan : describePreview(plan, createCode(plan, ctx)));
  }
  const name = requireApp(ctx);
  const key = `${ctx.client.baseUrl} ${name}`;
  if (inProgress.has(key)) throw new ToolError(`Nothing was changed. Another call is changing ${name} right now; wait for its result.`);
  inProgress.add(key);
  try {
    const sent = await sendConfirmed(confirm, args, ctx, makePlan);
    if (typeof sent === "string") return textResult(`Nothing was changed. ${sent}`);
    await waitUntilVisible(sent, name, ctx);
    inProgress.delete(key);
    return await reportResult(sent, name, giveUpAt, ctx);
  } finally {
    inProgress.delete(key);
  }
}

async function openApp(args: ToolArgs, ctx: ToolContext): Promise<Application> {
  const name = requireApp(ctx);
  args.requireString("instance", "A change never goes to the active instance on its own. Use list_instances to see the names.");
  const app = await ctx.client.getApplication(name, ctx.signal);
  ctx.policy.assertAllowed(ctx.instance.config, app, ctx.registry.getFilePath());
  if (app.deleting) throw new ToolError(`${name} is being deleted, so it cannot be changed.`);
  return app;
}

/** Whatever this throws, Argo CD has not carried out anything. */
async function sendConfirmed(confirm: string, args: ToolArgs, ctx: ToolContext, makePlan: PlanMaker): Promise<SentChange | string> {
  try {
    const plan = await makePlan(await openApp(args, ctx), true);
    if (typeof plan === "string") return plan;
    const code = createCode(plan, ctx);
    if (code !== confirm) {
      const reason = `The code "${confirm}" does not fit, because the state or the arguments are not the ones of its preview. This is the new preview:`;
      throw new ToolError([reason, ...describePreview(plan, code)].join("\n"));
    }
    return { plan, lostAnswer: await send(plan, ctx) };
  } catch (err) {
    if (err instanceof ToolError) err.message = `Nothing was changed. ${err.message}`;
    throw err;
  }
}

/** Throws only when the request was certainly not carried out. */
async function send({ request }: ChangePlan, { client, signal, recordChange }: ToolContext): Promise<string | null> {
  signal.throwIfAborted();
  recordChange(request);
  try {
    await client.sendChange(request, signal);
    return null;
  } catch (err) {
    if (!(err instanceof ToolError) || wasRefused(err)) throw err;
    return err.message;
  }
}

function wasRefused(err: ToolError): boolean {
  if (err instanceof ConnectionError) return err.beforeSending;
  return err instanceof AuthError || (err instanceof ApiError && err.status < 500);
}

async function waitUntilVisible({ plan, lostAnswer }: SentChange, app: string, ctx: ToolContext): Promise<void> {
  const { client, signal } = ctx;
  const read = (limit: AbortSignal): Promise<AppState> => readAppState(client, app, limit, { focus: plan.rollout });
  const { done, error } = await poll({ read, isDone: plan.isVisible, intervalMs: 1_000, timeoutMs: VISIBLE_WITHIN_MS, signal });
  if (done) return;
  const outcome = lostAnswer
    ? `It is not known whether the ${plan.title} was carried out, because the answer of Argo CD got lost: ${lostAnswer}`
    : `Argo CD accepted the ${plan.title}.`;
  const sign = error
    ? `The state of ${app} could not be read afterwards: ${error.message}`
    : `${app} showed no sign of it within ${VISIBLE_WITHIN_MS / 1000}s.`;
  throw new ToolError([outcome, sign, "Look at the app with get_app or get_rollout before trying again."].join("\n"));
}

async function reportResult({ plan, lostAnswer }: SentChange, app: string, giveUpAt: number, ctx: ToolContext): Promise<ToolResult> {
  const { client, signal } = ctx;
  const read = (limit: AbortSignal): Promise<AppState> => readAppState(client, app, limit, { focus: plan.rollout });
  const timeoutMs = Math.max(giveUpAt - Date.now(), 0);
  const { state, error } = await poll({ read, isDone: plan.isDone, intervalMs: 2_000, timeoutMs, signal });
  let report: ChangeReport;
  try {
    if (!state) throw error ?? new ToolError("Argo CD did not answer in time.");
    report = await plan.report(state);
  } catch (err) {
    if (!(err instanceof ToolError)) throw err;
    throw new ToolError(`The ${plan.title} was started, but its result could not be read: ${err.message}\nUse wait_for_app to see how it goes.`);
  }
  const lines = [...report.lines];
  if (!plan.isVisible(state)) lines.push("Something else changed the app in the meantime, so this may not be the result of this change.");
  if (error) lines.push(`This may be out of date, because the last reading failed: ${error.message}`);
  if (lostAnswer) lines.push(`The answer of Argo CD got lost, but the app shows that the ${plan.title} was carried out. ${lostAnswer}`);
  if (report.failed) throw new ToolError(lines.join("\n"));
  return textResult(lines);
}

function describePreview({ title, preview }: ChangePlan, code: string): string[] {
  return [
    `Preview of the ${title}. Nothing has been changed yet.`,
    ...preview,
    `Ask the user first only if they did not ask for this change, or if the preview shows something they may not expect, such as a warning, another version or a deletion. Otherwise their request is the approval: call this tool again with the same arguments and confirm: "${code}".`,
  ];
}

function createCode({ request, basis }: ChangePlan, { client }: ToolContext): string {
  const content = JSON.stringify([client.baseUrl, request.method, request.path, basis]);
  return createHash("sha256").update(content).digest("hex").slice(0, 8);
}
