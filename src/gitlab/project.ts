import type { Exec } from '../auth.js';

/** A GitLab project: the instance host and the full project path (`group/subgroup/name`). */
export interface GitlabTarget {
  host: string;
  project: string;
}

const SEGMENT = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d+)?$/i;

function projectPath(raw: string): string | null {
  const p = raw
    .replace(/\/-\/.*$/, '') // https://gitlab.com/g/p/-/pipelines
    .replace(/\.git$/, '')
    .replace(/^\/+|\/+$/g, '');
  const parts = p.split('/');
  if (parts.length < 2 || !parts.every((s) => SEGMENT.test(s) && s !== '.' && s !== '..')) return null;
  return parts.join('/');
}

/**
 * `gitlab:group/project` (gitlab.com), an https URL on any GitLab host, or an ssh remote. Returns null for anything
 * else, github.com included. Plain http is refused: the token would travel in clear text.
 */
export function parseGitlab(input: string): GitlabTarget | null {
  const s = input.trim();
  let m: RegExpExecArray | null;
  if ((m = /^gitlab:(.+)$/i.exec(s))) {
    const project = projectPath(m[1]!);
    return project ? { host: 'gitlab.com', project } : null;
  }
  if ((m = /^https:\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/i.exec(s))) {
    const host = m[1]!.toLowerCase();
    const project = projectPath(m[2]!);
    if (!HOST.test(host) || host === 'github.com' || host.endsWith('.github.com') || !project) return null;
    return { host, project };
  }
  if ((m = /^(?:ssh:\/\/)?git@([^:/]+)(?::\d+)?[:/](.+)$/i.exec(s))) {
    const host = m[1]!.toLowerCase();
    const project = projectPath(m[2]!);
    if (!HOST.test(host) || host === 'github.com' || !project) return null;
    return { host, project };
  }
  return null;
}

/**
 * The origin remote, when it points at GitLab. Only hosts that are plainly GitLab (gitlab.com, or a name with
 * `gitlab` in it) are taken from a remote: a token is never sent to a host the user did not name.
 */
export function gitlabOrigin(cwd: string, exec: Exec): GitlabTarget | null {
  const url = exec('git', ['-c', 'core.fsmonitor=false', 'remote', 'get-url', 'origin'], cwd) || '';
  const t = parseGitlab(url);
  return t && /(^|\.)gitlab\./.test(t.host) ? t : null;
}

/** `https://gitlab.com/api/v4/` */
export function apiBase(host: string): string {
  return `https://${host}/api/v4/`;
}

/** The project path as one URL segment, as the GitLab API wants it. */
export function projectId(project: string): string {
  return encodeURIComponent(project);
}

/**
 * The GitLab token: GITLAB_TOKEN, then the glab CLI's stored token for that host. Optional: public projects can be
 * read without one, except their job logs. A GitHub token is never used here.
 */
export function findGitlabToken(env: NodeJS.ProcessEnv, host: string, exec: Exec): string {
  const fromEnv = (env.GITLAB_TOKEN ?? '').trim();
  if (fromEnv) return fromEnv;
  const fromCli = (exec('glab', ['config', 'get', 'token', '--host', host]) ?? '').trim();
  return /^[\w.-]{10,}$/.test(fromCli) ? fromCli : '';
}

export function gitlabHeaders(token: string): Record<string, string> {
  return token ? { Accept: 'application/json', 'PRIVATE-TOKEN': token } : { Accept: 'application/json' };
}
