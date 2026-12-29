import { ToolError } from "@/errors.js";

/** Reads tool arguments. The SDK does not check them against the input schema. */
export class ToolArgs {
  private readonly raw: Record<string, unknown>;

  constructor(raw: Record<string, unknown>) {
    this.raw = raw;
  }

  string(name: string): string | undefined {
    const value = this.raw[name];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string" && typeof value !== "number") throw new ToolError(`"${name}" must be a string.`);
    return String(value).trim() || undefined;
  }

  requireString(name: string, hint: string): string {
    const value = this.string(name);
    if (!value) throw new ToolError(`"${name}" is required. ${hint}`);
    return value;
  }

  integer(name: string, fallback: number, max: number): number {
    const value = this.raw[name];
    if (value === undefined || value === null || value === "") return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1) throw new ToolError(`"${name}" must be a positive whole number.`);
    return Math.min(parsed, max);
  }

  boolean(name: string): boolean {
    const value = this.raw[name];
    if (value === undefined || value === null) return false;
    if (typeof value === "boolean") return value;
    if (value === "true" || value === "false") return value === "true";
    throw new ToolError(`"${name}" must be true or false.`);
  }
}
