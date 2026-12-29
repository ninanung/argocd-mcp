export interface RawRollout {
  metadata?: { uid?: string; generation?: number; annotations?: Record<string, string> };
  spec?: {
    paused?: boolean;
    workloadRef?: unknown;
    template?: PodTemplate;
    rollbackWindow?: unknown;
    strategy?: {
      blueGreen?: { autoPromotionEnabled?: boolean; autoPromotionSeconds?: number; scaleDownDelaySeconds?: number };
      canary?: { steps?: RolloutStep[] };
    };
  };
  status?: {
    observedGeneration?: string;
    workloadObservedGeneration?: string;
    phase?: string;
    message?: string;
    abort?: boolean;
    stableRS?: string;
    currentPodHash?: string;
    currentStepIndex?: number;
    pauseConditions?: { reason?: string; startTime?: string }[] | null;
    blueGreen?: { activeSelector?: string };
  };
}

export interface PodTemplate {
  spec?: { containers?: { name?: string; image?: string }[] };
}

export type RolloutStep = Record<string, unknown> & {
  setWeight?: number;
  pause?: { duration?: string | number };
};

export interface RolloutState {
  uid: string;
  /** False until the controller has seen the latest change. What it wrote about the state is then out of date. */
  observed: boolean;
  strategy: "BlueGreen" | "Canary" | "unknown";
  phase: string;
  message: string;
  /** Pod template hash of the version that users reach. */
  servingHash: string;
  /** Pod template hash of the newest version; equal to `servingHash` once it is promoted. */
  newestHash: string;
  promoted: boolean;
  aborted: boolean;
  /** Set while the rollout waits for a promotion. */
  pause: { reasons: string[]; since: string | null; endsAt: string | null } | null;
  steps: string[];
  currentStep: number;
  /** How long BlueGreen keeps the pods of the previous version after the switch. Null for other strategies. */
  previousKeptSeconds: number | null;
}
