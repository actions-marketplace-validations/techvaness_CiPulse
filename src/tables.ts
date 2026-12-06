import { groupBy, percentiles } from './stats.js';
import type { Bucket, Job, JobRow, Run, StepRow, TriggerRow } from './types.js';

export const PR_EVENTS = new Set([
  'pull_request',
  'pull_request_target',
  'merge_group',
  // GitLab
  'merge_request_event',
  'external_pull_request_event',
]);

export function triggerRows(runs: readonly Run[]): TriggerRow[] {
  const events = [...new Set(runs.map((r) => r.event))].sort();
  return [...events, 'ALL'].map((event) => {
    const sel = runs.filter((r) => event === 'ALL' || r.event === event).map((r) => r.wall);
    return { event, ...percentiles(sel) };
  });
}

/** A job that never ran (billing lock, no runner, invalid workflow) measures nothing. */
export function jobRan(job: Job): boolean {
  if (job.stepsKnown === false) return Boolean(job.startedAt) && job.completedAt !== null;
  return job.steps.length > 0;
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
      setup: percentiles(js.map((j) => (j.stepsKnown === false ? null : j.setup))),
      running: percentiles(js.map((j) => (j.stepsKnown === false ? null : j.running))),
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
      bucket: ss[0]!.bucket,
    }));
}

/** Seconds per bucket summed over every job. Waiting is queue time, which is not billed. */
export function buckets(runs: readonly Run[]): Bucket[] {
  const sum = { waiting: 0, setup: 0, running: 0, teardown: 0 };
  for (const j of runs.flatMap((r) => r.jobs)) {
    // A job without its phases (no log) is left out whole: its split is unknown, not zero, and counting only its
    // waiting time would make waiting look like all of the time.
    if (j.stepsKnown === false) continue;
    sum.waiting += j.waiting || 0;
    sum.setup += j.setup || 0;
    sum.running += j.running || 0;
    sum.teardown += j.teardown || 0;
  }
  return (Object.keys(sum) as Bucket['bucket'][])
    .map((bucket) => ({ bucket, seconds: sum[bucket] }))
    .sort((a, b) => b.seconds - a.seconds);
}
