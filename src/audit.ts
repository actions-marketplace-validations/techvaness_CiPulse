import { createRequire } from 'node:module';
import { flakiness } from './rules/flakiness.js';
import { builtinRules } from './rules/index.js';
import type { AuditContext, Rule } from './rules/types.js';
import { stepBucket } from './split.js';
import { estimateCost, groupBy, percentiles } from './stats.js';
import type { Bucket, Finding, Job, JobRow, Report, Run, Status, StepRow, TriggerRow } from './types.js';

const pkg = createRequire(import.meta.url)('../package.json') as { version: string };
export const VERSION = pkg.version;

export type FailOn = 'fail' | 'warn' | 'never';

const PR_EVENTS = new Set(['pull_request', 'pull_request_target', 'merge_group']);

export function triggerRows(runs: readonly Run[]): TriggerRow[] {
  const events = [...new Set(runs.map((r) => r.event))].sort();
  return [...events, 'ALL'].map((event) => {
    const sel = runs.filter((r) => event === 'ALL' || r.event === event).map((r) => r.wall);
    return { event, ...percentiles(sel) };
  });
}

/** Per job name: waiting, setup, running and total at p50 and p95. Sorted by name, like ci_audit.py. */
export function jobRows(runs: readonly Run[]): JobRow[] {
  const all = runs.flatMap((r) => r.jobs);
  return [...groupBy(all, (j) => j.name).entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, js]) => ({
      name,
      n: js.length,
      waiting: percentiles(js.map((j) => j.waiting)),
      setup: percentiles(js.map((j) => j.setup)),
      running: percentiles(js.map((j) => j.running)),
      total: percentiles(js.map((j) => j.total)),
    }));
}

/** Step by step p50 and p95 for one job name, in step order. */
export function stepRows(runs: readonly Run[], jobName: string): StepRow[] {
  const steps = runs.flatMap((r) => r.jobs.filter((j) => j.name === jobName).flatMap((j) => j.steps));
  const order = new Map<string, number>();
  for (const s of steps) order.set(s.name, Math.min(order.get(s.name) ?? Infinity, s.number));
  return [...groupBy(steps, (s) => s.name).entries()]
    .sort(([a], [b]) => order.get(a)! - order.get(b)!)
    .map(([name, ss]) => ({
      name,
      n: ss.length,
      duration: percentiles(ss.map((s) => s.duration)),
      bucket: stepBucket(name),
    }));
}

/** Seconds per bucket summed over every job. Waiting is queue time, which is not billed. */
export function buckets(runs: readonly Run[]): Bucket[] {
  const sum = { waiting: 0, setup: 0, running: 0, teardown: 0 };
  for (const j of runs.flatMap((r) => r.jobs)) {
    sum.waiting += j.waiting || 0;
    sum.setup += j.setup || 0;
    sum.running += j.running || 0;
    sum.teardown += j.teardown || 0;
  }
  return (Object.keys(sum) as Bucket['bucket'][])
    .map((bucket) => ({ bucket, seconds: sum[bucket] }))
    .sort((a, b) => b.seconds - a.seconds);
}

export function runRules(ctx: AuditContext, rules: readonly Rule[] = builtinRules): Finding[] {
  const out: Finding[] = [];
  for (const rule of rules) {
    try {
      out.push(...rule.run(ctx));
    } catch (e) {
      out.push({
        id: rule.id,
        status: 'WARN',
        message: `Rule crashed: ${e instanceof Error ? e.message : String(e)}`,
        evidence: [],
        fix: 'Please report this at https://github.com/techvaness/CiPulse/issues with the command you ran.',
      });
    }
  }
  return out;
}

export interface AuditInput {
  repo: string;
  workflow: string | null;
  runs: Run[];
  publicRepo: boolean;
  rules?: readonly Rule[];
}

/** A job that never ran a step (billing lock, no runner, invalid workflow) measures nothing. */
export function jobRan(job: Job): boolean {
  return job.steps.length > 0;
}

/** Runs with at least one job that ran, keeping only the jobs that ran. Timings come from these alone. */
export function measurable(runs: readonly Run[]): Run[] {
  return runs.filter((r) => r.jobs.some(jobRan)).map((r) => ({ ...r, jobs: r.jobs.filter(jobRan) }));
}

/** Turns collected runs into the full report. Pure: no network, no clock. */
export function buildReport(input: AuditInput): Report {
  const all = input.runs;
  const runs = measurable(all);
  const pr = runs.filter((r) => PR_EVENTS.has(r.event));
  const prRuns = pr.length ? pr : runs;
  const jobs = jobRows(runs);
  const prJobs = pr.length ? jobRows(pr) : jobs;
  const ctx: AuditContext = {
    runs,
    allRuns: all,
    prRuns,
    prFallback: !pr.length,
    byTrigger: triggerRows(runs),
    jobs,
    prJobs,
  };
  const findings = runRules(ctx, input.rules);

  const slowest = [...jobs].sort((a, b) => (b.total.p50 ?? 0) - (a.total.p50 ?? 0))[0];
  const counts: Record<Status, number> = { FAIL: 0, WARN: 0, INFO: 0, PASS: 0 };
  for (const f of findings) counts[f.status] += 1;
  const dates = all.map((r) => r.createdAt.slice(0, 10)).sort();
  const outcomes = { success: 0, failure: 0, cancelled: 0, other: 0 };
  for (const r of all) {
    const c = r.conclusion;
    if (c === 'success' || c === 'failure' || c === 'cancelled') outcomes[c] += 1;
    else outcomes.other += 1;
  }

  return {
    tool: 'cipulse',
    version: VERSION,
    repo: input.repo,
    workflow: input.workflow,
    window: { runs: all.length, measured: runs.length, from: dates[0] ?? '', to: dates[dates.length - 1] ?? '' },
    byTrigger: ctx.byTrigger,
    jobs,
    slowestJob: slowest ? { name: slowest.name, steps: stepRows(runs, slowest.name) } : null,
    buckets: buckets(runs),
    cost: estimateCost(
      runs.flatMap((r) => r.jobs),
      input.publicRepo,
    ),
    outcomes,
    flakiness: flakiness(all),
    findings,
    counts,
    runs: all,
  };
}

const RANK: Record<Status, number> = { FAIL: 2, WARN: 1, INFO: 0, PASS: 0 };

/** 1 when a finding is at or above the --fail-on level, else 0. */
export function exitCode(report: Report, failOn: FailOn): number {
  if (failOn === 'never') return 0;
  const bar = failOn === 'warn' ? 1 : 2;
  return report.findings.some((f) => RANK[f.status] >= bar) ? 1 : 0;
}
