import { ArgocdClient } from "@/argocd-client.js";
import { PasswordAuth } from "@/auth/password-login.js";
import type { SessionStore } from "@/auth/session-store.js";
import { SsoAuth } from "@/auth/sso-login.js";
import { StaticTokenAuth } from "@/auth/static-token.js";
import { errorMessage, ToolError } from "@/errors.js";
import { suggestClosest } from "@/fuzzy-match.js";
import { getFileMtime, getInstancesFilePath, loadInstances } from "@/instance-config.js";
import type { InstanceConfig, LoadedInstances } from "@/instance-config.js";
import type { AuthProvider } from "@/interfaces/auth.js";
import type { ActiveSwitch, InstanceContext, RegistryState } from "@/interfaces/client-registry.js";
export type { ActiveSwitch, InstanceContext } from "@/interfaces/client-registry.js";

export class ClientRegistry {
  private readonly sessions: SessionStore;
  private state: RegistryState | null = null;
  private activeKey: string | null = null;

  constructor(sessions: SessionStore) {
    this.sessions = sessions;
  }

  /** Reads the instances file when it changed. Returns what the caller should tell the user. */
  refresh(): string[] {
    const { state } = this;
    if (!state) {
      this.state = this.build(loadInstances());
      return [];
    }
    if (getFileMtime(state.loaded.filePath) === state.loaded.fileMtimeMs) return [];
    try {
      this.state = this.build(loadInstances());
    } catch (err) {
      return [`Warning: the changed instances file was not applied; the previous settings stay in use. ${errorMessage(err)}`];
    }
    const notices = [`Instances file changed and was read again: ${this.names().join(", ")}.`];
    if (this.activeKey && !this.state.instances.has(this.activeKey)) {
      this.activeKey = null;
      notices.push(`The active instance was removed; "${this.getActive().name}" is active now.`);
    }
    return notices;
  }

  resolve(name?: string): InstanceContext {
    if (!name) return this.getActive();
    const found = this.current().instances.get(name.toLowerCase());
    if (found) return found;
    const similar = suggestClosest(name, this.names(), 3);
    const hint = similar.length > 0 ? ` Did you mean ${similar.join(" or ")}?` : "";
    throw new ToolError(`Unknown instance "${name}".${hint} Registered: ${this.names().join(", ")}.`);
  }

  setActive(name: string): ActiveSwitch {
    const previous = this.getActive();
    const current = this.resolve(name);
    this.activeKey = current.name.toLowerCase();
    return { previous, current };
  }

  getActive(): InstanceContext {
    const { instances, loaded } = this.current();
    const active = instances.get(this.activeKey ?? loaded.defaultName.toLowerCase());
    if (!active) throw new ToolError("The active instance is not registered.");
    return active;
  }

  getDefaultName(): string {
    return this.current().loaded.defaultName;
  }

  list(): InstanceContext[] {
    return [...this.current().instances.values()];
  }

  names(): string[] {
    return this.list().map((instance) => instance.name);
  }

  getFilePath(): string {
    return this.state?.loaded.filePath ?? getInstancesFilePath();
  }

  /** Turns an alias, or an address whose host is an alias, into the app name. */
  resolveApp(nameOrAlias: string): string {
    const { aliases } = this.current().loaded;
    const key = nameOrAlias.toLowerCase();
    return aliases.get(key) ?? aliases.get(getHost(key) ?? key) ?? nameOrAlias;
  }

  getAliases(app: string): string[] {
    return [...this.current().loaded.aliases].filter(([, target]) => target === app).map(([alias]) => alias);
  }

  private current(): RegistryState {
    if (!this.state) throw new ToolError(`No instance is registered in ${getInstancesFilePath()}.`);
    return this.state;
  }

  private build(loaded: LoadedInstances): RegistryState {
    const instances = new Map<string, InstanceContext>();
    for (const config of loaded.instances) {
      const key = config.name.toLowerCase();
      // An unchanged instance keeps its client, and with it an open sign-in or a refused password.
      const known = this.state?.instances.get(key);
      const unchanged = known && JSON.stringify(known.config) === JSON.stringify(config);
      instances.set(
        key,
        unchanged ? known : { name: config.name, config, client: new ArgocdClient(config.url, this.createAuth(config)) }
      );
    }
    return { instances, loaded };
  }

  private createAuth({ url, token, username, password }: InstanceConfig): AuthProvider {
    if (token) return new StaticTokenAuth(token);
    if (username && password) return new PasswordAuth(url, username, password);
    return new SsoAuth(url, this.sessions);
  }
}

/** Host of `https://shop.example.com/path` or `shop.example.com/path`; null for a plain word. */
export function getHost(text: string): string | null {
  const match = text.trim().match(/^(?:https?:\/\/)?([^/\s?#]+\.[^/\s?#]+)/i);
  return match ? match[1].toLowerCase() : null;
}
