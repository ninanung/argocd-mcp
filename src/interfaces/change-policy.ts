/** What may be changed on one instance. A name counts only when it matches exactly. */
export interface ChangeScope {
  apps: string[];
  projects: string[];
}
