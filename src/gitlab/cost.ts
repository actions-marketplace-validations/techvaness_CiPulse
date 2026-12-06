import type { Cost, CostLine, Job } from '../types.js';

/**
 * Cost factors of GitLab-hosted runners on GitLab.com, by runner tag: compute minutes used per minute of job time.
 * Source: docs.gitlab.com/ci/pipelines/compute_minutes and the hosted runner pages, checked 2026-12-06. Jobs with
 * no tag run on `saas-linux-small-amd64`.
 */
export const COST_FACTORS: Record<string, number> = {
  'saas-linux-small-amd64': 1,
  'saas-linux-medium-amd64': 2,
  'saas-linux-large-amd64': 3,
  'saas-linux-xlarge-amd64': 6,
  'saas-linux-2xlarge-amd64': 12,
  'saas-linux-small-arm64': 1,
  'saas-linux-medium-arm64': 2,
  'saas-linux-large-arm64': 3,
  'saas-windows-medium-amd64': 1,
  'saas-macos-medium-m1': 6,
  'saas-macos-large-m2pro': 12,
};
export const GITLAB_RATES_CHECKED = '2026-12-06';
/** USD per additional compute minute: $10 per 1,000 (about.gitlab.com/pricing, checked 2026-12-06). */
export const USD_PER_COMPUTE_MINUTE = 0.01;

export interface RunnerInfo {
  is_shared?: boolean | null;
  runner_type?: string | null;
}

/**
 * The runner tag a job is priced by and its cost factor. Only GitLab's own instance runners on GitLab.com use
 * compute minutes; a project or group runner, or any runner of a self-managed instance, costs GitLab nothing.
 * An instance runner with a tag cipulse does not know is counted, not priced (factor null).
 */
export function gitlabRunner(
  host: string,
  runner: RunnerInfo | null | undefined,
  tags: readonly string[],
): { label: string; factor: number | null } {
  const hosted = host === 'gitlab.com' && runner?.runner_type === 'instance_type';
  if (!hosted) return { label: 'own runner', factor: 0 };
  const known = tags.find((t) => t in COST_FACTORS);
  if (known) return { label: known, factor: COST_FACTORS[known]! };
  if (!tags.length) return { label: 'saas-linux-small-amd64', factor: 1 };
  return { label: `hosted (${tags.join(', ')})`, factor: null };
}

/** Compute minutes and an estimate in dollars, from each job's time and its runner's cost factor. */
export function estimateGitlabCost(jobs: readonly Job[], publicRepo: boolean, host: string): Cost {
  const by = new Map<string, CostLine>();
  for (const j of jobs) {
    if (j.total === null) continue;
    const factor = j.costFactor ?? null;
    const label =
      factor === 0
        ? 'own runner'
        : (j.labels.find((l) => l in COST_FACTORS) ??
          (j.labels.length ? `hosted (${j.labels.join(', ')})` : 'saas-linux-small-amd64'));
    const line = by.get(label) ?? {
      runner: label,
      jobs: 0,
      minutes: 0,
      rate: factor === null ? null : factor * USD_PER_COMPUTE_MINUTE,
      usd: null,
    };
    line.jobs += 1;
    line.minutes += (j.total / 60) * (factor ?? 1);
    by.set(label, line);
  }
  const lines = [...by.values()].sort((a, b) => b.minutes - a.minutes);
  let usd = 0;
  for (const l of lines) {
    l.minutes = Math.round(l.minutes * 10) / 10;
    // `minutes` are compute minutes (job time times the factor), so the dollar price is flat per compute minute.
    l.usd = l.rate === null ? null : l.rate === 0 ? 0 : Math.round(l.minutes * USD_PER_COMPUTE_MINUTE * 100) / 100;
    usd += l.usd ?? 0;
  }
  const own = host !== 'gitlab.com';
  const note = own
    ? `A self-managed GitLab (${host}) does not bill compute minutes: the minutes shown are runner time.`
    : `GitLab compute minutes: job time times the hosted runner's cost factor (checked ${GITLAB_RATES_CHECKED}). Dollars are at the price of additional minutes ($10 per 1,000); minutes inside your plan's monthly quota (400 on Free) cost nothing, and your own runners use none.` +
      (publicRepo ? ' Public projects in the GitLab for Open Source program use half.' : '') +
      (lines.some((l) => l.rate === null)
        ? ' Hosted runners with tags cipulse does not know are counted at factor 1 and not priced.'
        : '');
  return {
    lines,
    minutes: Math.round(lines.reduce((s, l) => s + l.minutes, 0) * 10) / 10,
    usd: Math.round(usd * 100) / 100,
    publicRepo,
    note,
  };
}
