import * as fs from "node:fs";
import * as path from "node:path";
import { errorMessage } from "@/errors.js";
import { getDataDir, resolveUserPath } from "@/instance-config.js";
import type { AuditEntry } from "@/interfaces/audit-log.js";
import { logger } from "@/logger.js";

export class AuditLog {
  private readonly filePath: string | null;

  constructor() {
    const configured = process.env.ARGOCD_MCP_AUDIT_LOG;
    const off = configured === "off" || configured === "false";
    this.filePath = off ? null : configured ? resolveUserPath(configured) : path.join(getDataDir(), "audit.log");
  }

  record(entry: AuditEntry): void {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      fs.appendFileSync(this.filePath, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
    } catch (err) {
      // A tool call must not fail because its log entry could not be written.
      logger.warn(`audit log write failed: ${errorMessage(err)}`);
    }
  }

  getPath(): string | null {
    return this.filePath;
  }
}
