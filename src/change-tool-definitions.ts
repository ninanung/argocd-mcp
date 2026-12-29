import { APP, defineTool } from "@/define-tool.js";
import type { ToolDefinition } from "@/interfaces/tools.js";

const TWO_CALLS =
  "The first call changes nothing: it returns a preview and a code. Call again with the code in confirm to carry it out. A user who asked for the change has approved it, so do not ask again, unless the preview shows something they may not expect.";
const RESULT = "It then waits up to 50 seconds for the result; wait_for_app waits longer.";
const ROLLOUT = { type: "string", description: "Rollout name. Only needed when the app has several." };

function defineChange(name: string, description: string, properties: Record<string, unknown> = {}): ToolDefinition {
  const all = {
    instance: { type: "string", description: "Argo CD instance from list_instances. A change never uses the active instance on its own." },
    app: APP,
    ...properties,
    confirm: { type: "string", description: "The code from the preview. Leave it out in the first call." },
  };
  return defineTool(name, `${description} ${TWO_CALLS}`, all, ["instance", "app"], { readOnlyHint: false, destructiveHint: true });
}

/** Offered only when the user allowed changes for at least one instance. */
export const CHANGE_TOOL_DEFINITIONS: ToolDefinition[] = [
  defineChange(
    "sync_app",
    `Deploy an app from Git (a sync). The preview looks for new commits and lists what changes; exactly that commit is deployed. ${RESULT}`,
    { prune: { type: "boolean", description: "Also delete resources that are no longer in Git. Default false." } }
  ),
  defineChange(
    "promote_rollout",
    `Go on with a Rollout that waits for a promotion, so that users get the newest version. The pause is there to check that version first: after a sync, go on only if the user asked for the promotion too. ${RESULT}`,
    {
      name: ROLLOUT,
      to: {
        type: "string",
        enum: ["next", "full"],
        description: "How far: next goes on until the next pause, full skips all remaining steps and analysis. Only needed for a canary with steps left; ask the user unless they said it.",
      },
    }
  ),
  defineChange(
    "rollback_app",
    `Deploy a past version of an app again. Not possible while auto-sync is on. Git stays as it is, so the next sync deploys the newest commit again. ${RESULT}`,
    { id: { type: "number", description: "History id from get_app_history." } }
  ),
  defineChange(
    "abort_rollout",
    "Stop the running update of a Rollout: all users get the previous version. For a version that is fully promoted already, use rollback_app.",
    { name: ROLLOUT }
  ),
  defineChange("retry_rollout", `Start the aborted update of a Rollout again from the beginning. ${RESULT}`, { name: ROLLOUT }),
  defineChange("terminate_sync", "Stop the sync or rollback that is running now. What it applied so far stays."),
];
