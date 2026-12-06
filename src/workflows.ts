import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { parseRepo, type Exec } from './auth.js';
import { GitHubError, type Client } from './github.js';
import type { Run } from './types.js';

/** One step of a workflow job, as written in the YAML. */
export interface WfStep {
  index: number;
  name?: string;
  uses?: string;
  run?: string;
  with: Record<string, unknown>;
  /** `true`, an expression string, or undefined. */
  continueOnError?: boolean | string;
  /** The name GitHub shows for this step in a run: its name, else `Run <first line>`, else `Run <uses>`. */
  label: string;
}

export interface WfJob {
  id: string;
  name?: string;
  /** Matches the job names GitHub shows in runs, matrix expansions included. */
  matches: RegExp;
  hasMatrix: boolean;
  needs: string[];
  continueOnError?: boolean | string;
  /** Job-level concurrency cancel-in-progress, if set. */
  cancelInProgress?: boolean | string;
  timeoutMinutes?: number;
  /** A call to a reusable workflow (`uses:` on the job): its steps are not here. */
  reusable?: string;
  steps: WfStep[];
  /** GitLab: the job clones the whole history (`GIT_DEPTH: 0`). */
  fullClone?: boolean;
  /** GitLab: the job has a cache (its own, from `default:` or the global one). */
  cacheDeclared?: boolean;
  /** GitLab: `retry:` on the job. `when` is `always` unless narrowed. */
  retry?: { max: number; when: string[] };
}

export interface Workflow {
  /** `.github/workflows/ci.yml` */
  path: string;
  file: string;
  name?: string;
  events: string[];
  /** Workflow-level concurrency, if any. */
  cancelInProgress?: boolean | string;
  hasConcurrency: boolean;
  jobs: WfJob[];
  /** Set when the file is not valid YAML or not a workflow; the rules skip it. */
  error?: string;
  /** GitLab: files pulled in with `include:`, which cipulse does not follow, so their jobs are not checked. */
  includes?: number;
}

export interface Workflows {
  /** Where they came from: `local checkout` or `api.github.com at <sha>`. */
  source: string;
  files: Workflow[];
}

const MAX_BYTES = 512 * 1024;

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined;
}

function flag(v: unknown): boolean | string | undefined {
  if (v === true || v === 'true') return true;
  if (v === false || v === 'false') return false;
  return typeof v === 'string' ? v : undefined;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `Node ${{ matrix.node }} on ${{ matrix.os }}` becomes /^Node .+? on .+?$/; an unnamed matrix job is `id (a, b)`. */
export function jobNamePattern(id: string, name: string | undefined, hasMatrix: boolean): RegExp {
  if (name) {
    const parts = name.split(/\$\{\{[^}]*\}\}/);
    // A name that is only expressions would match every job: match none rather than guess.
    if (!parts.join('').trim()) return /(?!)/;
    const body = parts.map(escapeRe).join('.*?');
    // GitHub appends the matrix values when the name has no expression in it.
    return new RegExp(`^${body}${hasMatrix && parts.length === 1 ? '( \\(.*\\))?' : ''}$`);
  }
  return new RegExp(`^${escapeRe(id)}${hasMatrix ? '( \\(.*\\))?' : ''}$`);
}

function stepLabel(s: Record<string, unknown>): string {
  const name = str(s.name);
  if (name) return name;
  const run = str(s.run);
  if (run) return `Run ${run.trim().split('\n')[0]!.trim()}`;
  const uses = str(s.uses);
  return uses ? `Run ${uses}` : '';
}

/** Parses one workflow file. Never throws: a broken file comes back with `error` set. */
export function parseWorkflow(file: string, text: string): Workflow {
  const base: Workflow = { path: `.github/workflows/${file}`, file, events: [], hasConcurrency: false, jobs: [] };
  let doc: unknown;
  try {
    doc = parse(text, { maxAliasCount: 50, prettyErrors: false });
  } catch (e) {
    return { ...base, error: `not valid YAML (${e instanceof Error ? e.message.split('\n')[0] : 'parse error'})` };
  }
  const d = obj(doc);
  if (!('jobs' in d)) return { ...base, error: 'no jobs' };
  const on = d.on ?? d.true; // YAML 1.1 parsers read a bare `on` as true
  const events = typeof on === 'string' ? [on] : Array.isArray(on) ? on.map(String) : Object.keys(obj(on));
  const conc = d.concurrency;
  const jobs: WfJob[] = Object.entries(obj(d.jobs)).map(([id, raw]) => {
    const j = obj(raw);
    const hasMatrix = Object.keys(obj(obj(j.strategy).matrix)).length > 0 || typeof obj(j.strategy).matrix === 'string';
    const name = str(j.name);
    const needs = typeof j.needs === 'string' ? [j.needs] : Array.isArray(j.needs) ? j.needs.map(String) : [];
    const steps = (Array.isArray(j.steps) ? j.steps : []).map((rawStep, index) => {
      const s = obj(rawStep);
      return {
        index,
        name: str(s.name),
        uses: str(s.uses),
        run: str(s.run),
        with: obj(s.with),
        continueOnError: flag(s['continue-on-error']),
        label: stepLabel(s),
      };
    });
    const timeout = typeof j['timeout-minutes'] === 'number' ? j['timeout-minutes'] : undefined;
    return {
      id,
      name,
      matches: jobNamePattern(id, name, hasMatrix),
      hasMatrix,
      needs,
      continueOnError: flag(j['continue-on-error']),
      cancelInProgress: typeof j.concurrency === 'object' ? flag(obj(j.concurrency)['cancel-in-progress']) : undefined,
      timeoutMinutes: timeout,
      reusable: str(j.uses),
      steps,
    };
  });
  return {
    ...base,
    name: str(d.name),
    events,
    hasConcurrency: conc !== undefined && conc !== null,
    cancelInProgress: typeof conc === 'object' ? flag(obj(conc)['cancel-in-progress']) : undefined,
    jobs,
  };
}

const WORKFLOW_FILE = /^[A-Za-z0-9_.-]+\.ya?ml$/;

/** Reads `.github/workflows/*.yml` from a local checkout. Symlinks and oversized files are skipped. */
export function loadLocal(root: string, only?: string): Workflows | null {
  const dir = path.join(root, '.github', 'workflows');
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => WORKFLOW_FILE.test(n) && (!only || n === only));
  } catch {
    return null;
  }
  const files: Workflow[] = [];
  for (const n of names.sort()) {
    const full = path.join(dir, n);
    try {
      const st = statSync(full);
      if (!st.isFile() || st.size > MAX_BYTES) continue;
      files.push(parseWorkflow(n, readFileSync(full, 'utf8')));
    } catch {
      // unreadable: skip
    }
  }
  return { source: 'local checkout', files };
}

interface ContentItem {
  name: string;
  path: string;
  type: string;
  size?: number;
}

/** Reads the workflow files through the API at a commit, so they match the runs being measured. */
export async function loadRemote(client: Client, repo: string, ref: string, only?: string): Promise<Workflows> {
  const q = `?ref=${encodeURIComponent(ref)}`;
  const list = await client.get<ContentItem[]>(`repos/${repo}/contents/.github/workflows${q}`, { immutable: true });
  const wanted = (Array.isArray(list) ? list : []).filter(
    (f) => f.type === 'file' && WORKFLOW_FILE.test(f.name) && (!only || f.name === only) && (f.size ?? 0) <= MAX_BYTES,
  );
  const files = await Promise.all(
    wanted
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(async (f) => {
        const body = await client.get<{ content?: string; encoding?: string }>(
          `repos/${repo}/contents/.github/workflows/${encodeURIComponent(f.name)}${q}`,
          { immutable: true },
        );
        const text =
          body.encoding === 'base64' && body.content ? Buffer.from(body.content, 'base64').toString('utf8') : '';
        return parseWorkflow(f.name, text);
      }),
  );
  return { source: `api.github.com at ${ref.slice(0, 7)}`, files };
}

/**
 * The workflow files the YAML rules read. A local checkout of the same repository wins (so a change can be checked
 * before it is pushed); otherwise they come through the API at the commit the newest run tested. Never fatal.
 */
export async function loadWorkflows(
  client: Client,
  repo: string,
  workflow: string | undefined,
  runs: Run[],
  cwd: string,
  exec: Exec,
): Promise<Workflows | null> {
  const only = workflow && /\.ya?ml$/.test(workflow) ? workflow : undefined;
  const origin = parseRepo(exec('git', ['-c', 'core.fsmonitor=false', 'remote', 'get-url', 'origin'], cwd) || '');
  let found: Workflows | null = null;
  if (origin && origin.toLowerCase() === repo.toLowerCase()) {
    const top = exec('git', ['-c', 'core.fsmonitor=false', 'rev-parse', '--show-toplevel'], cwd) || cwd;
    const local = loadLocal(top, only);
    if (local?.files.length) found = local;
  }
  const newest = runs.find((r) => r.jobs.length)?.headSha ?? runs[0]?.headSha;
  if (!found && newest) {
    try {
      found = await loadRemote(client, repo, newest, only);
    } catch (e) {
      if (!(e instanceof GitHubError)) throw e;
      return null;
    }
  }
  if (found && workflow && !only) {
    // A numeric workflow id: keep the file its runs came from.
    const paths = new Set(runs.map((r) => r.workflowPath).filter(Boolean));
    found = { ...found, files: found.files.filter((f) => paths.has(f.path)) };
  }
  return found;
}
