import type { Client } from './github.js';
import { secs, splitJob, ts, type ApiJob } from './split.js';
import type { Run } from './types.js';

/** Raw workflow run as the REST API returns it (only the fields cipulse reads). */
export interface ApiRun {
  id: number;
  name?: string | null;
  workflow_id: number;
  run_attempt: number;
  event: string;
  status?: string | null;
  conclusion: string | null;
  created_at: string;
  head_sha: string;
  head_branch?: string | null;
}

export interface CollectOptions {
  repo: string;
  workflow?: string;
  runs: number;
}

export interface Collected {
  runs: Run[];
  publicRepo: boolean;
}

/** Port of audit_run: started, unskipped jobs are split; wall time runs to the last job of any kind. */
export function toRun(run: ApiRun, apiJobs: readonly ApiJob[]): Run {
  const jobs = apiJobs.filter((j) => j.conclusion !== 'skipped' && j.started_at).map(splitJob);
  const ends = apiJobs.map((j) => ts(j.completed_at)).filter((t): t is number => t !== null);
  const wall = ends.length ? secs(ts(run.created_at), Math.max(...ends)) : null;
  return {
    id: run.id,
    workflowId: run.workflow_id,
    workflowName: run.name ?? '',
    event: run.event,
    headSha: run.head_sha,
    headBranch: run.head_branch ?? null,
    attempt: run.run_attempt,
    conclusion: run.conclusion,
    createdAt: run.created_at,
    wall,
    jobs,
  };
}

export function runsPath(repo: string, workflow: string | undefined): string {
  const base = workflow
    ? `repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs`
    : `repos/${repo}/actions/runs`;
  return `${base}?per_page=100&status=completed`;
}

/** The last `runs` completed runs, newest first, each with the jobs of its latest attempt. */
export async function collect(client: Client, opts: CollectOptions): Promise<Collected> {
  const info = await client.get<{ private?: boolean }>(`repos/${opts.repo}`);
  const raw = await client.paginate<ApiRun>(runsPath(opts.repo, opts.workflow), 'workflow_runs', opts.runs);
  const runs = await Promise.all(
    raw.map(async (r) => {
      const jobs = await client.paginate<ApiJob>(
        `repos/${opts.repo}/actions/runs/${r.id}/attempts/${r.run_attempt}/jobs?per_page=100`,
        'jobs',
        10_000,
        { immutable: true },
      );
      const run = toRun(r, jobs);
      if (r.run_attempt > 1) {
        const prev = await client
          .get<{ conclusion: string | null }>(`repos/${opts.repo}/actions/runs/${r.id}/attempts/${r.run_attempt - 1}`, {
            immutable: true,
          })
          .catch(() => null);
        run.previousAttemptConclusion = prev ? prev.conclusion : null;
      }
      return run;
    }),
  );
  return { runs, publicRepo: info.private === false };
}
