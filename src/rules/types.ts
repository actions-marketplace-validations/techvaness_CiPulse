import type { Finding, JobRow, Provider, Run, Status, TriggerRow } from '../types.js';
import type { Workflows } from '../workflows.js';

/** What every rule reads: the runs and the tables already computed from them. */
export interface AuditContext {
  /** Runs with at least one job that ran a step, keeping only those jobs. */
  runs: Run[];
  /** Every run in the window, including ones that never started. */
  allRuns: Run[];
  /** Pull request runs, or every run when the window has none. */
  prRuns: Run[];
  /** True when prRuns fell back to every run. */
  prFallback: boolean;
  byTrigger: TriggerRow[];
  jobs: JobRow[];
  /** Jobs measured over prRuns, which is what the budgets are about. */
  prJobs: JobRow[];
  /** The workflow files, or null when they could not be read (the YAML rules then stay silent). */
  workflows: Workflows | null;
  /** Words and fixes differ: a GitLab merge request is a GitHub pull request. */
  provider: Provider;
}

export interface Rule {
  id: string;
  title: string;
  run(ctx: AuditContext): Finding[];
}

/** PASS within budget, WARN over it, FAIL when clearly over (50%), as the fast-honest-ci skill enforces. */
export function against(value: number, budget: number): Status {
  if (value <= budget) return 'PASS';
  return value <= budget * 1.5 ? 'WARN' : 'FAIL';
}
