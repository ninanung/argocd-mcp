import { ToolError } from "@/errors.js";
import type { ToolContext } from "@/interfaces/tools.js";

export function requireApp({ app }: ToolContext): string {
  if (!app) throw new ToolError('"app" is required. Use search_apps to find the name.');
  return app;
}
