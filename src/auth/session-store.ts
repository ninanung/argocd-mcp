import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { sleep } from "@/async.js";
import { AuthError } from "@/errors.js";
import { getDataDir } from "@/instance-config.js";
import type { LockInfo, StoredSession } from "@/interfaces/session-store.js";
export type { StoredSession } from "@/interfaces/session-store.js";

const LOCK_POLL_MS = 100;
const LOCK_WAIT_MS = 90_000;
const LOCK_STALE_MS = 5 * 60_000;

/** SSO sessions on disk, shared by every argocd-mcp process of this user. */
export class SessionStore {
  private readonly dir: string;
  private readonly busy = new Set<Promise<unknown>>();

  constructor(dir = path.join(getDataDir(), "sessions")) {
    this.dir = dir;
  }

  read(url: string): StoredSession | null {
    let raw: Partial<StoredSession>;
    try {
      raw = JSON.parse(fs.readFileSync(this.filePath(url, "json"), "utf8")) as Partial<StoredSession>;
    } catch {
      return null;
    }
    if (raw.url !== url || typeof raw.issuer !== "string" || typeof raw.idToken !== "string") return null;
    return { url, issuer: raw.issuer, idToken: raw.idToken, refreshToken: raw.refreshToken ?? null };
  }

  write(session: StoredSession): void {
    this.ensureDir();
    const target = this.filePath(session.url, "json");
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(session), { mode: 0o600, flag: "wx" });
      fs.renameSync(temporary, target);
    } catch (err) {
      fs.rmSync(temporary, { force: true });
      throw err;
    }
  }

  /** Runs `work` while no other process renews or replaces the session of this server. */
  async withLock<T>(url: string, work: () => Promise<T>): Promise<T> {
    const running = this.runLocked(url, work);
    this.busy.add(running);
    try {
      return await running;
    } finally {
      this.busy.delete(running);
    }
  }

  /** Settles once no session is being renewed, so that exiting cannot lose a new token. */
  async whenIdle(): Promise<void> {
    await Promise.allSettled(this.busy);
  }

  private async runLocked<T>(url: string, work: () => Promise<T>): Promise<T> {
    const lockPath = this.filePath(url, "lock");
    const owner = await this.acquire(lockPath);
    try {
      return await work();
    } finally {
      if (readLock(lockPath)?.owner === owner) fs.rmSync(lockPath, { force: true });
    }
  }

  private async acquire(lockPath: string): Promise<string> {
    this.ensureDir();
    const lock: LockInfo = { owner: randomUUID(), pid: process.pid };
    const deadline = Date.now() + LOCK_WAIT_MS;
    while (Date.now() < deadline) {
      try {
        fs.writeFileSync(lockPath, JSON.stringify(lock), { mode: 0o600, flag: "wx" });
        return lock.owner;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
      if (isAbandoned(lockPath)) fs.rmSync(lockPath, { force: true });
      else await sleep(LOCK_POLL_MS);
    }
    throw new AuthError(`Another argocd-mcp process has been renewing this session for too long. If none is running, delete ${lockPath}.`);
  }

  private ensureDir(): void {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  private filePath(url: string, extension: "json" | "lock"): string {
    const readable = url.replace(/^https?:\/\//, "").replace(/[^a-zA-Z0-9.-]+/g, "_");
    const digest = createHash("sha256").update(url).digest("hex").slice(0, 8);
    return path.join(this.dir, `${readable}-${digest}.${extension}`);
  }
}

function readLock(lockPath: string): LockInfo | null {
  try {
    return JSON.parse(fs.readFileSync(lockPath, "utf8")) as LockInfo;
  } catch {
    return null;
  }
}

function isAbandoned(lockPath: string): boolean {
  let ageMs: number;
  try {
    ageMs = Date.now() - fs.statSync(lockPath).mtimeMs;
  } catch {
    return false;
  }
  if (ageMs > LOCK_STALE_MS) return true;
  const pid = readLock(lockPath)?.pid;
  return pid !== undefined && !isRunning(pid);
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
