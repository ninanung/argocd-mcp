import type { ArgocdClient, ChangeRequest } from "@/argocd-client.js";
import type { ChangePolicy } from "@/change-policy.js";
import type { ClientRegistry, InstanceContext } from "@/client-registry.js";
import type { ToolArgs } from "@/tool-args.js";

export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
  annotations: {
    readOnlyHint: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
  };
}

export interface ToolContext {
  registry: ClientRegistry;
  policy: ChangePolicy;
  instance: InstanceContext;
  client: ArgocdClient;
  /** App name after alias lookup; null when the call did not name one. */
  app: string | null;
  signal: AbortSignal;
  /** Has to be called right before a change is sent, so that the audit log has it even if this process ends. */
  recordChange: (request: ChangeRequest) => void;
}

/** What a tool call needs besides its arguments. */
export interface ToolEnvironment {
  registry: ClientRegistry;
  policy: ChangePolicy;
  signal: AbortSignal;
  onChange: (instance: string, request: ChangeRequest) => void;
}

export type InstanceToolHandler = (args: ToolArgs, ctx: ToolContext) => Promise<ToolResult>;
export type SharedToolHandler = (args: ToolArgs, env: ToolEnvironment) => ToolResult;

export interface ToolCallOutcome {
  result: ToolResult;
  instance?: string;
  error?: string;
}
