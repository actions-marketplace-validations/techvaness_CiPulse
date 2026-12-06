import { buildReport } from '../audit.js';
import type { Exec } from '../auth.js';
import { createClient, GitHubError, type Client, type FetchLike } from '../github.js';
import type { Report, Run } from '../types.js';
import type { Workflows } from '../workflows.js';
import { loadGitlabLocal, loadGitlabRemote } from './ci.js';
import { collectGitlab } from './collect.js';
import { apiBase, findGitlabToken, gitlabHeaders, gitlabOrigin, projectId, type GitlabTarget } from './project.js';

export interface GitlabSession {
  client: Client;
  /** Empty when no token was found: public projects still work, without their job logs. */
  token: string;
}

export function gitlabSession(
  target: GitlabTarget,
  deps: {
    env: NodeJS.ProcessEnv;
    exec: Exec;
    fetch?: FetchLike;
    cacheDir?: string | null;
    sleep?: (ms: number) => Promise<void>;
  },
): GitlabSession {
  const token = findGitlabToken(deps.env, target.host, deps.exec);
  const client = createClient({
    token,
    fetch: deps.fetch,
    cacheDir: deps.cacheDir,
    sleep: deps.sleep,
    base: apiBase(target.host),
    headers: gitlabHeaders,
    tokenHelp: 'Set GITLAB_TOKEN to a token with the read_api scope, or run `glab auth login`.',
  });
  return { client, token };
}

/** The CI file the rules read: the checkout when it is this project, else the API at the newest pipeline's commit. */
async function gitlabWorkflows(
  s: GitlabSession,
  target: GitlabTarget,
  runs: Run[],
  ciPath: string,
  cwd: string,
  exec: Exec,
): Promise<Workflows | null> {
  const mergeRequests = runs.some((r) => r.event === 'merge_request_event');
  const origin = gitlabOrigin(cwd, exec);
  if (origin && origin.host === target.host && origin.project.toLowerCase() === target.project.toLowerCase()) {
    const top = exec('git', ['-c', 'core.fsmonitor=false', 'rev-parse', '--show-toplevel'], cwd) || cwd;
    const local = loadGitlabLocal(top, ciPath, mergeRequests);
    if (local) return local;
  }
  const newest = runs.find((r) => r.jobs.length)?.headSha ?? runs[0]?.headSha;
  if (!newest) return null;
  try {
    return await loadGitlabRemote(s.client, target.host, target.project, newest, ciPath, mergeRequests);
  } catch (e) {
    if (!(e instanceof GitHubError)) throw e;
    return null;
  }
}

/** `.gitlab-ci.yml`, or the project's own CI file when it is a path in the repository (not another project). */
function ciFile(configured: string | null): string {
  return configured && /^[\w./-]+\.ya?ml$/.test(configured) && !configured.includes('..')
    ? configured
    : '.gitlab-ci.yml';
}

export async function gitlabReport(
  s: GitlabSession,
  target: GitlabTarget,
  opts: { runs: number; created?: string; logs: number; workflows: boolean; cwd: string; exec: Exec },
): Promise<Report> {
  const got = await collectGitlab(s.client, {
    host: target.host,
    project: target.project,
    runs: opts.runs,
    created: opts.created,
    logs: s.token ? opts.logs : 0,
  });
  const ciPath = ciFile(got.ciConfigPath);
  const workflows =
    opts.workflows && got.runs.length ? await gitlabWorkflows(s, target, got.runs, ciPath, opts.cwd, opts.exec) : null;
  return buildReport({
    repo: `${target.host}/${target.project}`,
    workflow: ciPath,
    runs: got.runs,
    publicRepo: got.publicRepo,
    workflows,
    provider: 'gitlab',
    host: target.host,
  });
}

/** A commit's time, for `compare` points. */
export async function gitlabCommit(
  s: GitlabSession,
  target: GitlabTarget,
  sha: string,
): Promise<{ sha: string; at: string | null }> {
  const c = await s.client.get<{ id: string; committed_date?: string }>(
    `projects/${projectId(target.project)}/repository/commits/${encodeURIComponent(sha)}`,
  );
  return { sha: c.id, at: c.committed_date ?? null };
}
