import type { InstanceContext } from "@/client-registry.js";
import { textResult } from "@/format.js";
import type { ToolEnvironment, ToolResult } from "@/interfaces/tools.js";
import type { ToolArgs } from "@/tool-args.js";

export function handleListInstances(_args: ToolArgs, { registry, policy }: ToolEnvironment): ToolResult {
  const instances = registry.list();
  const active = registry.getActive().name;
  const describe = ({ name, client, config }: InstanceContext): string => {
    const flags = [name === active ? "active" : "", name === registry.getDefaultName() ? "default" : ""].filter(Boolean);
    const title = `- ${name}${flags.length > 0 ? ` [${flags.join(", ")}]` : ""}: ${client.baseUrl}`;
    return [title, `    sign-in: ${client.auth.describe()}`, `    changes: ${policy.describe(config)}`].join("\n");
  };
  return textResult([
    `${instances.length} Argo CD instance(s) in ${registry.getFilePath()}`,
    ...instances.map(describe),
    "Pass `instance` to a tool for one call, or change the active one with use_instance.",
  ]);
}
