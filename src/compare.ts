import { UsageError } from './auth.js';
import type { Client } from './github.js';
import { PR_EVENTS } from './tables.js';
import type { JobRow, Percentiles, Report, Status } from './types.js';

/** Where a window starts or ends: a date, or a commit (its committer time, which is the merge time on main). */
export interface Point {
  input: string;
  kind: 'date' | 'commit';
  /** ISO time. */
  at: string;
  sha?: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const SHA = /^[0-9a-f]{7,40}$/i;

/** Looks a commit up on a provider other than GitHub (GitLab), returning its full SHA and commit time. */
export type CommitLookup = (sha: string) => Promise<{ sha: string; at: string | null }>;

export async function resolvePoint(client: Client, repo: string, input: string, lookup?: CommitLookup): Promise<Point> {
  const s = input.trim();
  if (DATE.test(s)) {
    const t = Date.parse(s.length === 10 ? `${s}T00:00:00Z` : s);
    if (Number.isNaN(t)) throw new UsageError(`Not a date: ${JSON.stringify(input)}.`);
    return { input: s, kind: 'date', at: new Date(t).toISOString() };
  }
  if (SHA.test(s) && lookup) {
    const c = await lookup(s);
    if (!c.at) throw new UsageError(`Commit ${s} has no commit date.`);
    return { input: s, kind: 'commit', at: new Date(c.at).toISOString(), sha: c.sha };
  }
  if (SHA.test(s)) {
    const c = await client.get<{ sha: string; commit?: { committer?: { date?: string } } }>(
      `repos/${repo}/commits/${encodeURIComponent(s)}`,
    );
    const at = c.commit?.committer?.date;
    if (!at) throw new UsageError(`Commit ${s} has no committer date.`);
    return { input: s, kind: 'commit', at: new Date(at).toISOString(), sha: c.sha };
  }
  throw new UsageError(`Not a date (2026-11-15) or a commit SHA: ${JSON.stringify(input)}.`);
}

/** The time filters for each window: before is everything created before its point, after from its point on. */
export function windows(before: Point | undefined, after: Point | undefined): { before: string; after: string } {
  const b = before ?? after;
  const a = after ?? before;
  if (!a || !b) throw new UsageError('compare needs --before, --after, or both.');
  if (Date.parse(b.at) > Date.parse(a.at)) throw new UsageError('--before must not be later than --after.');
  return { before: `<${b.at}`, after: `>=${a.at}` };
}

export interface DeltaRow {
  label: string;
  before: number | null;
  after: number | null;
  /** after minus before, in the row's unit. */
  change: number | null;
  /** Change as a share of before: -0.4 is 40% faster. */
  ratio: number | null;
  unit: 'seconds' | 'minutes' | 'count' | 'usd';
}

export interface Comparison {
  tool: 'cipulse';
  kind: 'compare';
  repo: string;
  workflow: string | null;
  points: { before?: Point; after?: Point };
  before: Report;
  after: Report;
  /** The headline rows: pull request wall time, setup, the bill per run, findings. */
  summary: DeltaRow[];
  /** p50 total per job name, both windows. */
  jobs: (DeltaRow & { p95Before: number | null; p95After: number | null })[];
  /** Plain warnings about the comparison itself (small windows, jobs that changed). */
  notes: string[];
}

function row(label: string, before: number | null, after: number | null, unit: DeltaRow['unit']): DeltaRow {
  const change = before === null || after === null ? null : after - before;
  const ratio = change === null || !before ? null : change / before;
  return { label, before, after, change, ratio, unit };
}

function wall(r: Report): Percentiles | undefined {
  const pr = r.byTrigger.filter((t) => PR_EVENTS.has(t.event));
  return pr.length === 1 ? pr[0] : (r.byTrigger.find((t) => t.event === 'ALL') ?? undefined);
}

function maxP50(jobs: JobRow[], key: 'setup' | 'waiting' | 'total'): number | null {
  const v = jobs.map((j) => j[key].p50).filter((x): x is number => x !== null);
  return v.length ? Math.max(...v) : null;
}

function count(r: Report, s: Status): number {
  return r.findings.filter((f) => f.status === s).length;
}

/** Builds the before and after table a speed-up pull request needs. */
export function compareReports(input: {
  repo: string;
  workflow: string | null;
  points: { before?: Point; after?: Point };
  before: Report;
  after: Report;
}): Comparison {
  const { before: b, after: a } = input;
  const perRun = (r: Report) => (r.window.measured ? r.cost.minutes / r.window.measured : null);
  const usdPerRun = (r: Report) => (r.window.measured ? r.cost.usd / r.window.measured : null);
  const wb = wall(b);
  const wa = wall(a);
  const summary: DeltaRow[] = [
    row('Result p50 (what the author waits for)', wb?.p50 ?? null, wa?.p50 ?? null, 'seconds'),
    row('Result p95', wb?.p95 ?? null, wa?.p95 ?? null, 'seconds'),
    row('Slowest job p50', maxP50(b.jobs, 'total'), maxP50(a.jobs, 'total'), 'seconds'),
    row('Worst setup p50', maxP50(b.jobs, 'setup'), maxP50(a.jobs, 'setup'), 'seconds'),
    row('Worst waiting p50', maxP50(b.jobs, 'waiting'), maxP50(a.jobs, 'waiting'), 'seconds'),
    row('Billed minutes per run', perRun(b), perRun(a), 'minutes'),
    row('Estimated cost per run', usdPerRun(b), usdPerRun(a), 'usd'),
    row('Reruns that turned green', b.flakiness.rerunsGreen.length, a.flakiness.rerunsGreen.length, 'count'),
    row('FAIL findings', count(b, 'FAIL'), count(a, 'FAIL'), 'count'),
    row('WARN findings', count(b, 'WARN'), count(a, 'WARN'), 'count'),
  ];
  const names = [...new Set([...b.jobs.map((j) => j.name), ...a.jobs.map((j) => j.name)])].sort();
  const jobs = names.map((name) => {
    const jb = b.jobs.find((j) => j.name === name);
    const ja = a.jobs.find((j) => j.name === name);
    return {
      ...row(name, jb?.total.p50 ?? null, ja?.total.p50 ?? null, 'seconds'),
      p95Before: jb?.total.p95 ?? null,
      p95After: ja?.total.p95 ?? null,
    };
  });

  const notes: string[] = [];
  for (const [label, r] of [
    ['before', b],
    ['after', a],
  ] as const) {
    if (r.window.measured < 10) {
      notes.push(`Only ${r.window.measured} measured runs ${label}: p95 is not meaningful yet, wait for more runs.`);
    }
  }
  const gone = names.filter((n) => !a.jobs.some((j) => j.name === n));
  const added = names.filter((n) => !b.jobs.some((j) => j.name === n));
  if (gone.length || added.length) {
    notes.push(
      `Jobs changed between the windows (${[...gone.map((n) => `-${n}`), ...added.map((n) => `+${n}`)].join(', ')}): compare like with like, and show that nothing is checked less.`,
    );
  }
  return {
    tool: 'cipulse',
    kind: 'compare',
    repo: input.repo,
    workflow: input.workflow,
    points: input.points,
    before: b,
    after: a,
    summary,
    jobs,
    notes,
  };
}
