import type { Client } from '../github.js';
import { secs, ts } from '../split.js';
import type { Job, Run, RunnerKind } from '../types.js';
import { gitlabRunner, type RunnerInfo } from './cost.js';
import { sectionsFromLog } from './logs.js';
import { projectId } from './project.js';

/** A pipeline as GET /projects/:id/pipelines lists it (only the fields cipulse reads). */
export interface GlPipeline {
  id: number;
  status: string;
  source: string;
  ref: string | null;
  sha: string;
  created_at: string;
}

/** A job as GET /projects/:id/pipelines/:id/jobs lists it. */
export interface GlJob {
  id: number;
  name: string;
  stage?: string;
  status: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  duration?: number | null;
  queued_duration?: number | null;
  allow_failure?: boolean;
  tag_list?: string[];
  runner?: (RunnerInfo & { description?: string | null }) | null;
}

export interface GitlabCollectOptions {
  host: string;
  project: string;
  runs: number;
  /** Only pipelines created in this range: `<ISO` or `>=ISO`, the same form as GitHub's `created` filter. */
  created?: string;
  /** Read the job logs of this many of the newest pipelines (0 skips logs). Needs a token. */
  logs: number;
}

const CONCLUSION: Record<string, string> = { success: 'success', failed: 'failure', canceled: 'cancelled' };
const FINISHED = new Set(Object.keys(CONCLUSION));

export function pipelinesPath(project: string, created?: string): string {
  let q = 'scope=finished&per_page=100&order_by=id&sort=desc';
  const m = created ? /^(<|>=)(.+)$/.exec(created) : null;
  if (m) q += `&${m[1] === '<' ? 'created_before' : 'created_after'}=${encodeURIComponent(m[2]!)}`;
  return `projects/${projectId(project)}/pipelines?${q}`;
}

function kindOf(host: string, j: GlJob): RunnerKind {
  const tags = (j.tag_list ?? []).map((t) => t.toLowerCase());
  if (gitlabRunner(host, j.runner, tags).factor === 0) return 'self-hosted';
  if (tags.some((t) => t.includes('windows'))) return 'windows';
  if (tags.some((t) => t.includes('macos'))) return 'macos';
  if (tags.some((t) => t.includes('arm64'))) return 'linux-arm';
  return 'linux';
}

/** One GitLab job in cipulse's model. Without a log, its phases are unknown (`stepsKnown: false`), not zero. */
export function toGitlabJob(host: string, j: GlJob, log: string | null): Job {
  const started = ts(j.started_at);
  const done = ts(j.finished_at);
  const total = typeof j.duration === 'number' ? j.duration : secs(started, done);
  // GitLab creates every job of a pipeline when the pipeline starts, and a later stage's job waits as `created`
  // until its turn. queued_duration is only the time it waited for a runner, which is what `waiting` means here;
  // `createdAt` becomes the moment it was queued, so the long-pole rule can see what it was waiting on.
  const waiting = typeof j.queued_duration === 'number' ? j.queued_duration : null;
  const queuedAt =
    started !== null && waiting !== null ? new Date(started - waiting * 1000).toISOString() : j.created_at;
  const steps = log ? sectionsFromLog(log) : null;
  let setup = 0;
  let teardown = 0;
  for (const s of steps ?? []) {
    if (s.bucket === 'setup') setup += s.duration ?? 0;
    if (s.bucket === 'teardown') teardown += s.duration ?? 0;
  }
  const tags = j.tag_list ?? [];
  return {
    id: j.id,
    name: j.name,
    conclusion: CONCLUSION[j.status] ?? j.status,
    runner: kindOf(host, j),
    labels: tags,
    createdAt: queuedAt,
    startedAt: j.started_at ?? '',
    completedAt: j.finished_at,
    waiting,
    setup,
    running: total === null ? null : steps ? Math.max(total - setup - teardown, 0) : total,
    teardown,
    total,
    steps: steps ?? [],
    stepsKnown: steps !== null,
    costFactor: gitlabRunner(host, j.runner, tags).factor,
  };
}

/**
 * One pipeline as a run. A job retried in the pipeline shows up once per try with the same name; the newest try
 * is the job, and the earlier ones make the pipeline's `attempt` and `previousAttemptConclusion`, so a pipeline
 * that went green only after a retry (by hand or by `retry:`) is counted as a rerun that turned green.
 */
export function toGitlabRun(
  host: string,
  p: GlPipeline,
  raw: readonly GlJob[],
  logs: ReadonlyMap<number, string>,
): Run {
  const byName = new Map<string, GlJob[]>();
  for (const j of [...raw].sort((a, b) => a.id - b.id)) byName.set(j.name, [...(byName.get(j.name) ?? []), j]);
  const latest = [...byName.values()].map((tries) => tries[tries.length - 1]!);
  const retried = [...byName.values()].flatMap((tries) => tries.slice(0, -1));
  const tries = Math.max(1, ...[...byName.values()].map((t) => t.length));
  const ran = latest.filter((j) => j.started_at);
  const ends = raw.map((j) => ts(j.finished_at)).filter((t): t is number => t !== null);
  const previous = retried.some((j) => j.status === 'failed')
    ? 'failure'
    : retried.some((j) => j.status === 'canceled')
      ? 'cancelled'
      : undefined;
  return {
    id: p.id,
    workflowId: 0,
    workflowName: '.gitlab-ci.yml',
    workflowPath: null,
    event: p.source,
    headSha: p.sha,
    headBranch: p.ref,
    attempt: tries,
    conclusion: CONCLUSION[p.status] ?? p.status,
    createdAt: p.created_at,
    wall: ends.length ? secs(ts(p.created_at), Math.max(...ends)) : null,
    ...(previous ? { previousAttemptConclusion: previous } : {}),
    jobs: ran.map((j) => toGitlabJob(host, j, logs.get(j.id) ?? null)),
  };
}

/** Projects larger than this send their logs truncated or not at all; cipulse reads at most this much of one. */
const MAX_LOG_BYTES = 8 * 1024 * 1024;

export async function collectGitlab(
  client: Client,
  opts: GitlabCollectOptions,
): Promise<{ runs: Run[]; publicRepo: boolean; ciConfigPath: string | null }> {
  const id = projectId(opts.project);
  const info = await client.get<{ visibility?: string; ci_config_path?: string | null }>(`projects/${id}`);
  const pipelines = (
    await client.paginate<GlPipeline>(pipelinesPath(opts.project, opts.created), '', opts.runs)
  ).filter((p) => FINISHED.has(p.status));
  const jobs = await Promise.all(
    pipelines.map((p) =>
      // Not cached as immutable: a finished pipeline can be retried, which adds jobs to it.
      client.paginate<GlJob>(`projects/${id}/pipelines/${p.id}/jobs?include_retried=true&per_page=100`, '', 1000),
    ),
  );
  const logs = new Map<number, string>();
  const withLogs = pipelines.slice(0, Math.max(0, opts.logs));
  await Promise.all(
    withLogs.flatMap((p, i) =>
      latestRan(jobs[i]!).map(async (j) => {
        try {
          // Logs are read for their section markers only and never kept on disk.
          const log = await client.text(`projects/${id}/jobs/${j.id}/trace`, { noStore: true });
          if (log.length <= MAX_LOG_BYTES) logs.set(j.id, log);
        } catch {
          // An erased or unreadable log leaves the job's phases unknown; its times still count.
        }
      }),
    ),
  );
  return {
    runs: pipelines.map((p, i) => toGitlabRun(opts.host, p, jobs[i]!, logs)),
    publicRepo: info.visibility === 'public',
    ciConfigPath: info.ci_config_path || null,
  };
}

function latestRan(raw: readonly GlJob[]): GlJob[] {
  const byName = new Map<string, GlJob>();
  for (const j of [...raw].sort((a, b) => a.id - b.id)) byName.set(j.name, j);
  return [...byName.values()].filter((j) => j.started_at && j.finished_at);
}
