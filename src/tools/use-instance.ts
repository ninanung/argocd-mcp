import { textResult } from "@/format.js";
import type { ToolEnvironment, ToolResult } from "@/interfaces/tools.js";
import type { ToolArgs } from "@/tool-args.js";

export function handleUseInstance(args: ToolArgs, { registry }: ToolEnvironment): ToolResult {
  const { previous, current } = registry.setActive(args.requireString("name", "Use list_instances to see the names."));
  const change = previous.name === current.name ? `"${current.name}" was already active` : `Active instance: ${previous.name} → ${current.name}`;
  return textResult(`${change} (${current.client.baseUrl}). Calls without \`instance\` go there.`);
}
