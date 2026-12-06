import { dur, pct } from '../stats.js';
import { cap, terms } from '../terms.js';
import { printable } from '../text.js';
import type { Finding, JobRow } from '../types.js';
import { against, type AuditContext, type Rule } from './types.js';

/** The budgets of the fast-honest-ci method, in seconds. */
export const BUDGETS = { prP50: 60, prP95: 120, waiting: 5, setup: 15, slowestJob: 35 } as const;

function scope(ctx: AuditContext): string {
  const t = terms(ctx.provider);
  return ctx.prFallback
    ? `No ${t.pr} ${t.run}s in the window, so measured over all ${ctx.runs.length} ${t.run}s.`
    : `Measured over ${ctx.prRuns.length} ${t.pr} ${t.run}s.`;
}

function wallRule(id: string, label: 'p50' | 'p95', budget: number): Rule {
  return {
    id,
    title: `Pull request result at ${label} under ${dur(budget)}`,
    run(ctx) {
      const v = pct(
        ctx.prRuns.map((r) => r.wall),
        label === 'p50' ? 50 : 95,
      );
      if (v === null) return [];
      const status = against(v, budget);
      return [
        {
          id,
          status,
          message:
            status === 'PASS'
              ? `${ctx.prFallback ? `A ${terms(ctx.provider).run}` : cap(`a ${terms(ctx.provider).pr}`)} gets its result in ${dur(v)} at ${label}, within the ${dur(budget)} budget.`
              : `${ctx.prFallback ? `A ${terms(ctx.provider).run}` : cap(`a ${terms(ctx.provider).pr}`)} waits ${dur(v)} for its result at ${label}; the budget is ${dur(budget)}.`,
          evidence: [scope(ctx)],
          fix:
            status === 'PASS'
              ? undefined
              : 'Fix the biggest bucket first (see the waiting, setup and slowest job findings), one small PR per change with before and after numbers.',
        },
      ];
    },
  };
}

/** Jobs whose p50 of `key` is over budget, worst first. */
function overBudget(jobs: JobRow[], key: 'waiting' | 'setup' | 'total', budget: number): JobRow[] {
  return jobs.filter((j) => (j[key].p50 ?? 0) > budget).sort((a, b) => (b[key].p50 ?? 0) - (a[key].p50 ?? 0));
}

function jobRule(id: string, title: string, key: 'waiting' | 'setup', budget: number, what: string, fix: string): Rule {
  return {
    id,
    title,
    run(ctx) {
      if (!ctx.prJobs.length) return [];
      // Nothing measured (GitLab jobs read without their logs have no setup): say nothing rather than pass.
      if (ctx.prJobs.every((j) => j[key].p50 === null)) return [];
      const over = overBudget(ctx.prJobs, key, budget);
      const worst = over[0];
      if (!worst) {
        const top = Math.max(...ctx.prJobs.map((j) => j[key].p50 ?? 0));
        return [
          {
            id,
            status: 'PASS',
            message: `Every job's ${what} is within ${dur(budget)} at p50 (worst ${dur(top)}).`,
            evidence: [scope(ctx)],
          },
        ];
      }
      return [
        {
          id,
          status: against(worst[key].p50 ?? 0, budget),
          message: `${over.length} of ${ctx.prJobs.length} jobs go over the ${dur(budget)} ${what} budget at p50; the worst takes ${dur(worst[key].p50)}.`,
          evidence: [
            scope(ctx),
            ...over
              .slice(0, 5)
              .map((j) => `${printable(j.name)}: p50 ${dur(j[key].p50)}, p95 ${dur(j[key].p95)} over ${j.n} runs`),
          ],
          fix,
        },
      ];
    },
  };
}

const slowestJob: Rule = {
  id: 'budget/slowest-job',
  title: `Slowest job under ${dur(BUDGETS.slowestJob)} at p50`,
  run(ctx) {
    const worst = overBudget(ctx.prJobs, 'total', -1)[0];
    if (!worst || worst.total.p50 === null) return [];
    const status = against(worst.total.p50, BUDGETS.slowestJob);
    const f: Finding = {
      id: 'budget/slowest-job',
      status,
      message:
        status === 'PASS'
          ? `The slowest job, ${printable(worst.name)}, takes ${dur(worst.total.p50)} at p50, within ${dur(BUDGETS.slowestJob)}.`
          : `The slowest job, ${printable(worst.name)}, takes ${dur(worst.total.p50)} at p50; the budget is ${dur(BUDGETS.slowestJob)}.`,
      evidence: [
        scope(ctx),
        `setup ${dur(worst.setup.p50)}, running ${dur(worst.running.p50)} at p50; p95 total ${dur(worst.total.p95)}`,
      ],
    };
    if (status !== 'PASS') {
      f.fix =
        'Read its step breakdown: remove repeated compiles and installs, run tests with concurrency matched to the cores, and split independent steps into parallel jobs.';
    }
    return [f];
  },
};

export const budgetRules: Rule[] = [
  wallRule('budget/pr-p50', 'p50', BUDGETS.prP50),
  wallRule('budget/pr-p95', 'p95', BUDGETS.prP95),
  jobRule(
    'budget/waiting',
    `Jobs wait under ${dur(BUDGETS.waiting)} for a runner`,
    'waiting',
    BUDGETS.waiting,
    'runner wait',
    'Cancel superseded runs with `concurrency: cancel-in-progress`, and check whether a busy runner pool or `needs` chain is the queue; move to faster runners only if waiting stays the measured bottleneck.',
  ),
  jobRule(
    'budget/setup',
    `Job setup under ${dur(BUDGETS.setup)}`,
    'setup',
    BUDGETS.setup,
    'setup',
    'Cache dependencies with a key seeded from main, use a blobless clone (`filter: blob:none`) instead of a full history, and keep the toolchain in the image.',
  ),
  slowestJob,
];
