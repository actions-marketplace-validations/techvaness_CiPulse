import { createRequire } from 'node:module';
import { flakiness } from './rules/flakiness.js';
import { builtinRules } from './rules/index.js';
import type { AuditContext, Rule } from './rules/types.js';
import { estimateCost } from './stats.js';
import { estimateGitlabCost } from './gitlab/cost.js';
import { buckets, jobRan, jobRows, PR_EVENTS, stepRows, triggerRows } from './tables.js';
import type { Finding, Provider, Report, Run, Status } from './types.js';
import type { Workflows } from './workflows.js';

export { buckets, jobRan, jobRows, stepRows, triggerRows } from './tables.js';

const pkg = createRequire(import.meta.url)('../package.json') as { version: string };
export const VERSION = pkg.version;

export type FailOn = 'fail' | 'warn' | 'never';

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
  workflows?: Workflows | null;
  rules?: readonly Rule[];
  /** Default `github`. */
  provider?: Provider;
  /** Default `api.github.com`. */
  host?: string;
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
    workflows: input.workflows ?? null,
    provider: input.provider ?? 'github',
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
    provider: ctx.provider,
    host: input.host ?? (ctx.provider === 'gitlab' ? 'gitlab.com' : 'api.github.com'),
    repo: input.repo,
    workflow: input.workflow,
    window: { runs: all.length, measured: runs.length, from: dates[0] ?? '', to: dates[dates.length - 1] ?? '' },
    byTrigger: ctx.byTrigger,
    jobs,
    slowestJob: slowest ? { name: slowest.name, steps: stepRows(runs, slowest.name) } : null,
    buckets: buckets(runs),
    cost:
      ctx.provider === 'gitlab'
        ? estimateGitlabCost(
            runs.flatMap((r) => r.jobs),
            input.publicRepo,
            input.host ?? 'gitlab.com',
          )
        : estimateCost(
            runs.flatMap((r) => r.jobs),
            input.publicRepo,
          ),
    outcomes,
    flakiness: flakiness(all),
    workflows: input.workflows
      ? {
          source: input.workflows.source,
          files: input.workflows.files.map((f) => ({
            path: f.path,
            error: f.error ?? null,
            ...(f.includes ? { includes: f.includes } : {}),
          })),
        }
      : null,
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
