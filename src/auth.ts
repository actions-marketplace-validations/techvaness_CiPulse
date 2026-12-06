import { execFileSync } from 'node:child_process';

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export type Exec = (cmd: string, args: string[], cwd?: string) => string;

/** Runs a program without a shell and returns its trimmed stdout, or '' when it fails or is missing. */
export const defaultExec: Exec = (cmd, args, cwd) => {
  try {
    return execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 15_000,
      windowsHide: true,
    }).trim();
  } catch {
    return '';
  }
};

/** GITHUB_TOKEN, then GH_TOKEN, then `gh auth token`. The token is returned, never printed. */
export function findToken(env: NodeJS.ProcessEnv = process.env, exec: Exec = defaultExec): string {
  const fromEnv = env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const fromGh = exec('gh', ['auth', 'token']);
  if (fromGh && !/\s/.test(fromGh)) return fromGh;
  throw new UsageError(
    'No GitHub token found. Set GITHUB_TOKEN or GH_TOKEN, or sign in with `gh auth login`. Read access to Actions is enough.',
  );
}

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;

/** `owner/repo`, a github.com URL (https or ssh), or null when it is not one. */
export function parseRepo(input: string): string | null {
  const s = input.trim();
  const m =
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::\d+)?\/|git:\/\/github\.com\/)?([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(
      s,
    );
  if (!m) return null;
  const [owner, repo] = [m[1]!, m[2]!];
  if (!NAME.test(owner) || !NAME.test(repo) || owner.startsWith('.') || repo === '.' || repo === '..') return null;
  return `${owner}/${repo}`;
}

/** The repository named on the command line, or the origin remote of the current folder. */
export function resolveRepo(arg: string | undefined, cwd: string, exec: Exec = defaultExec): string {
  if (arg) {
    const repo = parseRepo(arg);
    if (!repo) throw new UsageError(`Not a GitHub repository: ${JSON.stringify(arg)}. Use owner/repo.`);
    return repo;
  }
  const url = exec('git', ['-c', 'core.fsmonitor=false', 'remote', 'get-url', 'origin'], cwd);
  const repo = url ? parseRepo(url) : null;
  if (!repo) {
    throw new UsageError('No repository given and the current folder has no github.com origin remote. Use owner/repo.');
  }
  return repo;
}

/** A workflow file name (`ci.yml`) or numeric id; anything else is refused before it reaches a URL. */
export function checkWorkflow(workflow: string | undefined): string | undefined {
  if (workflow === undefined) return undefined;
  const w = workflow.replace(/^\.github\/workflows\//, '');
  if (/^\d+$/.test(w) || /^[A-Za-z0-9_.-]+\.ya?ml$/.test(w)) return w;
  throw new UsageError(`Not a workflow file name or id: ${JSON.stringify(workflow)}. Use for example ci.yml.`);
}
