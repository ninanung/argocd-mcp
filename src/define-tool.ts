import type { ToolDefinition } from "@/interfaces/tools.js";

export const APP = {
  type: "string",
  description: "Application name, or an alias from the instances file. Use search_apps to find it.",
};

export function defineTool(
  name: string,
  description: string,
  properties: Record<string, unknown> = {},
  required: string[] = [],
  annotations: ToolDefinition["annotations"] = { readOnlyHint: true }
): ToolDefinition {
  return { name, description, inputSchema: { type: "object", properties, ...(required.length > 0 ? { required } : {}) }, annotations };
}
