import type { Job, RunnerKind, Step } from './types.js';

type Bucket = Step['bucket'];

/**
 * Steps that prepare a job rather than check anything. Port of SETUP_PATTERNS in the fast-honest-ci
 * skill's ci_audit.py: keep the two in step so their numbers stay comparable.
 */
export const SETUP_RE = new RegExp(
  [
    '^set up job$',
    '^initialize containers$',
    'checkout',
    'setup',
    'set up',
    'action-setup',
    '^install',
    'cache',
    'restore',
    'toolchain',
  ].join('|'),
  'i',
);
export const TEARDOWN_RE = /^post |^complete job$|^stop containers$/i;

/** Raw job as the GitHub REST API returns it (only the fields cipulse reads). */
export interface ApiJob {
  id: number;
  name: string;
  status?: string;
  conclusion: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  labels?: string[];
  steps?: ApiStep[] | null;
}

export interface ApiStep {
  name: string;
  number: number;
  conclusion: string | null;
  started_at?: string | null;
  completed_at?: string | null;
}

export function ts(s: string | null | undefined): number | null {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

/** Seconds from a to b, or null when either is missing. */
export function secs(a: number | null, b: number | null): number | null {
  return a === null || b === null ? null : (b - a) / 1000;
}

/**
 * Unnamed `run:` steps show as `Run <first line>`, so `Run npm ci` slips past `^install`. cipulse's default
 * classifier also counts dependency installs by command. `ci_audit` keeps the script's patterns exactly.
 */
export const INSTALL_RE =
  /^run (sudo )?(npm (ci|install|i)\b|pnpm (install|i)\b|yarn( install)?( --|$)|yarn install|bun install\b|(python3? -m )?pip3? install\b|poetry install\b|uv (sync|pip install)\b|composer install\b|bundle install\b|go mod download\b|apt-get (update|install)\b|npx playwright install\b)/i;

export type Classifier = 'cipulse' | 'ci_audit';

export function stepBucket(name: string, classifier: Classifier = 'cipulse'): Bucket {
  if (TEARDOWN_RE.test(name)) return 'teardown';
  if (SETUP_RE.test(name)) return 'setup';
  if (classifier === 'cipulse' && INSTALL_RE.test(name)) return 'setup';
  return 'running';
}

/**
 * Which price list a job's runner is on, from its labels. Only GitHub's standard hosted labels are priced;
 * larger runners (`-large`, `-xlarge`, custom names) are `other`, because their rate depends on a size the
 * labels do not reveal.
 */
export function runnerKind(labels: readonly string[] | undefined): RunnerKind {
  const ls = (labels ?? []).map((l) => l.toLowerCase());
  if (ls.includes('self-hosted')) return 'self-hosted';
  for (const l of ls) {
    if (/^ubuntu-(latest|slim|\d+\.\d+)-arm$/.test(l) || /^ubuntu-\d+\.\d+-arm64$/.test(l)) return 'linux-arm';
    if (/^ubuntu-(latest|slim|\d+\.\d+)$/.test(l)) return 'linux';
    if (/^windows-(latest|\d+)(-arm)?$/.test(l) || l === 'windows-11-arm') return 'windows';
    if (/^macos-(latest|\d+)(-intel)?$/.test(l)) return 'macos';
  }
  return 'other';
}

/** Port of split_job: waiting, setup, running, teardown and total for one job, in seconds. */
export function splitJob(job: ApiJob, classifier: Classifier = 'cipulse'): Job {
  const created = ts(job.created_at);
  const started = ts(job.started_at);
  const done = ts(job.completed_at);
  const waiting = secs(created, started);
  let setup = 0;
  let teardown = 0;
  const steps: Step[] = [];
  for (const st of job.steps ?? []) {
    const raw = secs(ts(st.started_at), ts(st.completed_at));
    const d = raw || 0;
    const bucket = stepBucket(st.name, classifier);
    if (bucket === 'teardown') teardown += d;
    else if (bucket === 'setup') setup += d;
    steps.push({ name: st.name, number: st.number, conclusion: st.conclusion, duration: raw, bucket });
  }
  const total = secs(started, done);
  const running = total === null ? null : Math.max(total - setup - teardown, 0);
  return {
    id: job.id,
    name: job.name,
    conclusion: job.conclusion,
    runner: runnerKind(job.labels),
    labels: job.labels ?? [],
    createdAt: job.created_at,
    startedAt: job.started_at ?? '',
    completedAt: job.completed_at,
    waiting,
    setup,
    running,
    teardown,
    total,
    steps,
  };
}
