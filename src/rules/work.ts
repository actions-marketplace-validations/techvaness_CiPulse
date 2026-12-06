import { BUDGETS } from './budgets.js';
import { INSTALL_RE } from '../split.js';
import { pct, dur } from '../stats.js';
import { plural, printable } from '../text.js';
import type { Finding, Run } from '../types.js';
import type { Rule } from './types.js';

/** A dependency install step, by the name GitHub shows. */
function isInstall(name: string): boolean {
  return INSTALL_RE.test(name) || /^install( dependencies| deps|ing dependencies)?\b/i.test(name);
}

/**
 * The same dependency install paid in several jobs of one run. Parallel jobs each need their dependencies, so the
 * fix is never fewer jobs for its own sake: it is making each copy cheap (a warm cache), or merging jobs that are
 * smaller than their own setup.
 */
const repeatedInstall: Rule = {
  id: 'work/repeated-install',
  title: 'Dependency installs are not paid again in every job',
  run(ctx) {
    if (!ctx.runs.length) return [];
    const perRun: number[] = [];
    const copies: number[] = [];
    const each: number[] = [];
    const names = new Set<string>();
    for (const r of ctx.runs) {
      let total = 0;
      let n = 0;
      for (const j of r.jobs) {
        const steps = j.steps.filter((s) => isInstall(s.name) && s.duration !== null);
        if (!steps.length) continue;
        n += 1;
        for (const s of steps) {
          total += s.duration!;
          each.push(s.duration!);
          names.add(s.name);
        }
      }
      if (n >= 2) {
        perRun.push(total);
        copies.push(n);
      }
    }
    if (perRun.length < Math.max(1, ctx.runs.length / 2)) return [];
    const p50Each = pct(each, 50) ?? 0;
    const p50Total = pct(perRun, 50) ?? 0;
    const p50Copies = Math.round(pct(copies, 50) ?? 0);
    // Cheap installs (a warm cache) are not waste worth a finding.
    if (p50Each <= BUDGETS.setup) return [];
    return [
      {
        id: 'work/repeated-install',
        status: 'WARN',
        message: `Each run installs dependencies in ${p50Copies} jobs, ${dur(p50Each)} each at p50: ${dur(p50Total)} of runner time per run.`,
        evidence: [...names].slice(0, 4).map((n) => `step: ${printable(n)}`),
        fix: 'Make every copy cheap with a dependency cache keyed on the lockfile and seeded from main; merge jobs whose checks take less time than their own install.',
      },
    ];
  },
};

/**
 * For each job name, the jobs that were waiting on it (`needs`). GitHub queues a dependent job within a second or
 * two of the last job it needs finishing, so each later job is tied to the one job that finished closest before
 * it was created, and only when that gap is under 3 seconds. Jobs queued at the start of the run waited on nothing.
 */
function dependents(runs: readonly Run[]): Map<string, { runs: number; waiters: Set<string> }> {
  const out = new Map<string, { runs: number; waiters: Set<string> }>();
  for (const r of runs) {
    const start = Date.parse(r.createdAt);
    const edges = new Map<string, Set<string>>();
    for (const b of r.jobs) {
      const created = Date.parse(b.createdAt);
      if (created - start < 5000) continue;
      let best: { name: string; gap: number } | null = null;
      for (const a of r.jobs) {
        if (a === b || !a.completedAt) continue;
        const gap = created - Date.parse(a.completedAt);
        if (gap >= -1000 && gap <= 3000 && (!best || Math.abs(gap) < Math.abs(best.gap))) best = { name: a.name, gap };
      }
      if (!best) continue;
      const set = edges.get(best.name) ?? new Set<string>();
      set.add(b.name);
      edges.set(best.name, set);
    }
    for (const [name, waiters] of edges) {
      const e = out.get(name) ?? { runs: 0, waiters: new Set<string>() };
      e.runs += 1;
      for (const w of waiters) e.waiters.add(w);
      out.set(name, e);
    }
  }
  return out;
}

const longPole: Rule = {
  id: 'work/long-pole',
  title: 'No long job holds the rest of the run back',
  run(ctx) {
    if (!ctx.runs.length) return [];
    const deps = dependents(ctx.runs);
    const out: Finding[] = [];
    for (const row of ctx.jobs) {
      const d = deps.get(row.name);
      if (!d || d.runs < row.n / 2) continue;
      const p50 = row.total.p50 ?? 0;
      if (p50 <= BUDGETS.slowestJob) continue;
      const waiters = [...d.waiters];
      out.push({
        id: 'work/long-pole',
        status: 'WARN',
        message: `${waiters.length === 1 ? `${printable(waiters[0]!)} waits` : `${plural(waiters.length, 'job')} wait`} for ${printable(row.name)} to finish before starting, and ${printable(row.name)} takes ${dur(p50)} at p50.`,
        evidence: [
          `waiting: ${waiters.slice(0, 5).map(printable).join(', ')}${waiters.length > 5 ? ', ...' : ''}`,
          `seen in ${d.runs} of ${row.n} runs`,
        ],
        fix: 'Shorten the job everything waits on (split it, or build once and share the output as an artifact), and drop `needs` from jobs that do not use its output.',
      });
    }
    return out;
  },
};

export const workRules: Rule[] = [repeatedInstall, longPole];
