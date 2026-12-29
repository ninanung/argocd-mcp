export interface ContainerChoice {
  /** Undefined lets Argo CD decide, which works for pods with one container. */
  name: string | undefined;
  others: string[];
}

export interface PodManifest {
  metadata?: { annotations?: Record<string, string> };
  spec?: { containers?: { name?: string }[] };
}
