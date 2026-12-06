/** Where the runs come from. */
export type Provider = 'github' | 'gitlab';

/** Runner kinds GitHub prices differently. `other` is a larger or custom runner: counted, not priced. */
export type RunnerKind = 'linux' | 'linux-arm' | 'windows' | 'macos' | 'self-hosted' | 'other';

export interface Step {
  name: string;
  number: number;
  conclusion: string | null;
  /** Seconds, or null when the step never ran. */
  duration: number | null;
  bucket: 'setup' | 'running' | 'teardown';
}

/** One job of one run attempt, split into the buckets a PR author waits through. */
export interface Job {
  id: number;
  name: string;
  conclusion: string | null;
  runner: RunnerKind;
  labels: string[];
  createdAt: string;
  startedAt: string;
  completedAt: string | null;
  /** Queued for a runner: started_at minus created_at. */
  waiting: number | null;
  /** Runner boot, checkout, toolchain, cache restore and install steps. */
  setup: number;
  /** Everything else: the actual checks. */
  running: number | null;
  /** Post steps and job completion. */
  teardown: number;
  /** started_at to completed_at, what the runner is busy (and billed) for. */
  total: number | null;
  steps: Step[];
  /**
   * False when the job ran but its phases could not be read (a GitLab job log without a token): setup, running and
   * teardown are then unknown and left out of every percentile, never counted as zero. Undefined means known.
   */
  stepsKnown?: boolean;
  /** GitLab compute minutes per minute of job time (the hosted runner's cost factor), or null when not billed. */
  costFactor?: number | null;
}

export interface Run {
  id: number;
  workflowId: number;
  workflowName: string;
  workflowPath: string | null;
  event: string;
  headSha: string;
  headBranch: string | null;
  attempt: number;
  conclusion: string | null;
  createdAt: string;
  /** Run created_at to the last job's completed_at: what the author waits for. */
  wall: number | null;
  /** Conclusion of the previous attempt, when this run is a rerun and it could be read. */
  previousAttemptConclusion?: string | null;
  jobs: Job[];
}

export type Status = 'FAIL' | 'WARN' | 'INFO' | 'PASS';

export interface Finding {
  /** Stable id, `area/kebab-name`. Never changes once released. */
  id: string;
  status: Status;
  /** One sentence ending with a period. */
  message: string;
  /** The numbers behind the finding, one per line. */
  evidence: string[];
  /** One actionable sentence. Never suggests checking less. */
  fix?: string;
}

export interface Percentiles {
  n: number;
  p50: number | null;
  p95: number | null;
}

export interface TriggerRow extends Percentiles {
  event: string;
}

export interface JobRow {
  name: string;
  n: number;
  waiting: Percentiles;
  setup: Percentiles;
  running: Percentiles;
  total: Percentiles;
}

export interface StepRow {
  name: string;
  n: number;
  duration: Percentiles;
  bucket: 'setup' | 'running' | 'teardown';
}

export interface Bucket {
  bucket: 'waiting' | 'setup' | 'running' | 'teardown';
  seconds: number;
}

export interface CostLine {
  /** A GitHub runner kind, or a GitLab runner tag. */
  runner: string;
  jobs: number;
  /** Each job rounded up to a whole minute, as GitHub bills. */
  minutes: number;
  /** USD per minute, or null when GitHub publishes no rate for this runner. */
  rate: number | null;
  usd: number | null;
}

export interface Cost {
  lines: CostLine[];
  minutes: number;
  usd: number;
  /** Standard hosted runners cost nothing on public repositories. */
  publicRepo: boolean;
  note: string;
}

export interface Flakiness {
  reruns: { runId: number; attempt: number; conclusion: string | null; event: string; headSha: string }[];
  /** Reruns whose final attempt passed: a check that needed a second go. */
  rerunsGreen: number[];
  /** Same workflow and commit failed in one run and passed in a later one. */
  sameShaFlips: { headSha: string; failed: number[]; passed: number[] }[];
}

export interface Outcomes {
  success: number;
  failure: number;
  cancelled: number;
  other: number;
}

export interface Report {
  tool: 'cipulse';
  version: string;
  provider: Provider;
  /** The only host cipulse talked to: `api.github.com`, `gitlab.com` or a self-managed GitLab. */
  host: string;
  repo: string;
  workflow: string | null;
  /** `runs` read; `measured` of them ran at least one step and feed the timings. */
  window: { runs: number; measured: number; from: string; to: string };
  byTrigger: TriggerRow[];
  jobs: JobRow[];
  slowestJob: { name: string; steps: StepRow[] } | null;
  buckets: Bucket[];
  cost: Cost;
  outcomes: Outcomes;
  flakiness: Flakiness;
  /** The workflow files the YAML rules read, or null when they were not read. */
  workflows: { source: string; files: { path: string; error: string | null; includes?: number }[] } | null;
  findings: Finding[];
  counts: Record<Status, number>;
  runs: Run[];
}
