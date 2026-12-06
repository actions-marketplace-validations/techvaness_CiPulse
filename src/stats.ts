import type { Cost, CostLine, Percentiles, RunnerKind } from './types.js';

/** Port of pct in ci_audit.py: linear interpolation between closest ranks, nulls ignored. */
export function pct(values: readonly (number | null | undefined)[], p: number): number | null {
  const v = values.filter((x): x is number => typeof x === 'number' && !Number.isNaN(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const k = ((v.length - 1) * p) / 100;
  const lo = Math.floor(k);
  const hi = Math.min(lo + 1, v.length - 1);
  return v[lo]! + (v[hi]! - v[lo]!) * (k - lo);
}

export function percentiles(values: readonly (number | null | undefined)[]): Percentiles {
  return { n: values.length, p50: pct(values, 50), p95: pct(values, 95) };
}

/** Groups items by a key, keeping first-seen order of keys. */
export function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    const list = m.get(k);
    if (list) list.push(it);
    else m.set(k, [it]);
  }
  return m;
}

/**
 * USD per minute for GitHub's standard hosted runners. Source: docs.github.com/en/billing/reference/
 * actions-runner-pricing, checked 2026-12-06. GitHub dropped minute multipliers for a per-minute price per
 * runner; standard runners are free on public repositories and self-hosted runners are not billed.
 */
export const RATES: Record<RunnerKind, number | null> = {
  linux: 0.006,
  'linux-arm': 0.005,
  windows: 0.01,
  macos: 0.062,
  'self-hosted': 0,
  other: null,
};
export const RATES_CHECKED = '2026-12-06';

/** Estimated bill for a set of jobs: each job rounds up to a whole minute, then the runner's rate applies. */
export function estimateCost(jobs: readonly { runner: RunnerKind; total: number | null }[], publicRepo: boolean): Cost {
  const by = new Map<RunnerKind, CostLine>();
  for (const j of jobs) {
    if (j.total === null) continue;
    const line = by.get(j.runner) ?? { runner: j.runner, jobs: 0, minutes: 0, rate: RATES[j.runner], usd: null };
    line.jobs += 1;
    line.minutes += Math.max(1, Math.ceil(j.total / 60));
    by.set(j.runner, line);
  }
  const lines = [...by.values()].sort((a, b) => b.minutes - a.minutes);
  let usd = 0;
  for (const l of lines) {
    const free = l.runner === 'self-hosted' || (publicRepo && l.runner !== 'other');
    l.usd = l.rate === null ? null : free ? 0 : round2(l.minutes * l.rate);
    usd += l.usd ?? 0;
  }
  const unpriced = lines.some((l) => l.rate === null);
  const note =
    `Estimate from GitHub's published per-minute rates (checked ${RATES_CHECKED}); each job rounds up to a whole minute.` +
    (publicRepo ? ' Standard runners are free on public repositories.' : '') +
    (unpriced ? ' Larger or custom runners are counted in minutes but not priced.' : '');
  return { lines, minutes: lines.reduce((s, l) => s + l.minutes, 0), usd: round2(usd), publicRepo, note };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** `75` is `75s`, `125` is `2m 05s`, null is `-`. */
export function dur(s: number | null | undefined): string {
  if (s === null || s === undefined) return '-';
  const r = Math.round(s);
  if (r < 60) return `${r}s`;
  if (r < 3600) return `${Math.floor(r / 60)}m ${String(r % 60).padStart(2, '0')}s`;
  return `${Math.floor(r / 3600)}h ${String(Math.floor((r % 3600) / 60)).padStart(2, '0')}m`;
}
