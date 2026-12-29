import type { Application } from "@/argocd-model.js";

export interface SearchWord {
  text: string;
  /** Set when the word is an address. */
  host: string | null;
}

export interface SearchCandidate {
  app: Application;
  aliases: string[];
  /** What Argo CD lists, and the hosts of Istio routes when the search looked them up. */
  addresses: string[];
}
