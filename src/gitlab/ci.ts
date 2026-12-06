import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import type { Client } from '../github.js';
import type { WfJob, WfStep, Workflow, Workflows } from '../workflows.js';
import { projectId } from './project.js';

/** Top-level keys of a .gitlab-ci.yml that are not jobs. */
const GLOBAL_KEYS = new Set([
  'default',
  'include',
  'stages',
  'variables',
  'workflow',
  'spec',
  // Old globals, now under `default:`.
  'image',
  'services',
  'cache',
  'before_script',
  'after_script',
  'types',
]);

/** Retries for these reasons are infrastructure, not a check passing on a second go. */
const INFRA_RETRY = new Set([
  'runner_system_failure',
  'stuck_or_timeout_failure',
  'api_failure',
  'scheduler_failure',
  'data_integrity_failure',
  'runner_unsupported',
  'archived_failure',
  'stale_schedule',
  'unmet_prerequisites',
]);

const MAX_BYTES = 512 * 1024;
const MAX_EXTENDS = 11;

type Obj = Record<string, unknown>;

function obj(v: unknown): Obj {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
}

/** Deep merge for `extends:` (the child wins; arrays are replaced, not merged, as GitLab does). */
function merge(parent: Obj, child: Obj): Obj {
  const out: Obj = { ...parent };
  for (const [k, v] of Object.entries(child)) {
    const p = out[k];
    out[k] =
      p && typeof p === 'object' && !Array.isArray(p) && v && typeof v === 'object' && !Array.isArray(v)
        ? merge(p as Obj, v as Obj)
        : v;
  }
  return out;
}

/** Script lines: a string, or an array of strings and nested arrays (YAML anchors). */
function scriptLines(v: unknown): string[] {
  if (typeof v === 'string') return v.split('\n');
  if (Array.isArray(v)) return v.flatMap((x) => scriptLines(x));
  return [];
}

/** `3h 30m`, `90 minutes`, `1 hour`, `3600 seconds` in minutes; undefined when unreadable. */
export function durationMinutes(v: unknown): number | undefined {
  if (typeof v === 'number') return v / 60;
  if (typeof v !== 'string') return undefined;
  const unit: Record<string, number> = { s: 1 / 60, m: 1, h: 60, d: 1440 };
  let total = 0;
  let found = false;
  for (const m of v
    .toLowerCase()
    .matchAll(/(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)\b/g)) {
    total += Number(m[1]) * unit[m[2]![0]!]!;
    found = true;
  }
  if (!found && /^\s*\d+\s*$/.test(v)) return Number(v) / 60;
  return found ? total : undefined;
}

/** GitLab names `parallel: 3` jobs `test 1/3` and matrix jobs `test: [a, b]`. */
export function gitlabJobPattern(name: string, parallel: boolean): RegExp {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${esc}${parallel ? '( \\d+/\\d+|: \\[.*\\])?' : ''}$`);
}

function retryOf(v: unknown): WfJob['retry'] {
  if (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v))) {
    const max = Number(v);
    return max > 0 ? { max, when: ['always'] } : undefined;
  }
  const o = obj(v);
  const max = Number(o.max ?? 0);
  if (!(max > 0)) return undefined;
  const when = typeof o.when === 'string' ? [o.when] : Array.isArray(o.when) ? o.when.map(String) : ['always'];
  return { max, when };
}

/** True when every retry reason is infrastructure (a lost runner, an API error), which hides no failing check. */
export function infraOnly(retry: NonNullable<WfJob['retry']>): boolean {
  return retry.when.length > 0 && retry.when.every((w) => INFRA_RETRY.has(w));
}

function depthIsZero(vars: Obj): boolean {
  const d = vars.GIT_DEPTH;
  return d === 0 || d === '0' || (typeof d === 'object' && d !== null && String(obj(d).value) === '0');
}

/**
 * Parses a .gitlab-ci.yml into the shape the workflow rules read. Never throws: a broken file comes back with
 * `error` set. `extends:` and `default:` are applied; `include:` is counted but not followed.
 */
export function parseGitlabCi(file: string, text: string, opts: { mergeRequests: boolean }): Workflow {
  const base: Workflow = {
    path: file,
    file: path.basename(file),
    events: opts.mergeRequests ? ['merge_request_event', 'push'] : ['push'],
    hasConcurrency: false,
    jobs: [],
  };
  let doc: unknown;
  try {
    doc = parse(text, { maxAliasCount: 50, prettyErrors: false, merge: true });
  } catch (e) {
    return { ...base, error: `not valid YAML (${e instanceof Error ? e.message.split('\n')[0] : 'parse error'})` };
  }
  const d = obj(doc);
  const defaults = obj(d.default);
  const globalVars = obj(d.variables);
  const include = d.include;
  const includes = Array.isArray(include) ? include.length : include ? 1 : 0;

  const raw = new Map<string, Obj>();
  for (const [k, v] of Object.entries(d))
    if (!GLOBAL_KEYS.has(k) && v && typeof v === 'object' && !Array.isArray(v)) raw.set(k, v as Obj);

  const resolved = new Map<string, Obj>();
  const resolve = (name: string, depth: number, seen: Set<string>): Obj => {
    const own = raw.get(name) ?? {};
    if (depth > MAX_EXTENDS || seen.has(name)) return own;
    const ext =
      typeof own.extends === 'string' ? [own.extends] : Array.isArray(own.extends) ? own.extends.map(String) : [];
    let acc: Obj = {};
    for (const parent of ext) acc = merge(acc, resolve(parent, depth + 1, new Set([...seen, name])));
    return merge(acc, own);
  };
  for (const name of raw.keys()) resolved.set(name, resolve(name, 0, new Set()));

  const jobs: WfJob[] = [];
  for (const [name, j] of resolved) {
    if (name.startsWith('.') || !('script' in j)) continue; // hidden templates and trigger jobs
    const inherit = obj(j.inherit).default;
    const useDefaults = inherit !== false;
    const pick = (key: string): unknown =>
      key in j ? j[key] : useDefaults && key in defaults ? defaults[key] : d[key];
    const before = scriptLines(pick('before_script'));
    const script = scriptLines(j.script);
    const after = scriptLines(pick('after_script'));
    const steps: WfStep[] = [
      { index: 0, name: 'script', run: [...before, ...script].join('\n'), with: {}, label: 'step_script' },
    ];
    if (after.length)
      steps.push({ index: 1, name: 'after_script', run: after.join('\n'), with: {}, label: 'after_script' });
    const manual = j.when === 'manual';
    const af = j.allow_failure;
    const continueOnError =
      af === true ? (manual ? undefined : true) : af && typeof af === 'object' ? 'exit_codes' : undefined;
    const interruptible = pick('interruptible');
    const cache = pick('cache');
    const needs = (Array.isArray(j.needs) ? j.needs : []).map((n) =>
      typeof n === 'string' ? n : String(obj(n).job ?? ''),
    );
    const parallel = j.parallel !== undefined && j.parallel !== null;
    jobs.push({
      id: name,
      matches: gitlabJobPattern(name, parallel),
      hasMatrix: parallel,
      needs: needs.filter(Boolean),
      continueOnError,
      cancelInProgress: interruptible === true ? true : interruptible === false ? false : undefined,
      timeoutMinutes: durationMinutes(j.timeout),
      steps,
      fullClone: depthIsZero({ ...globalVars, ...obj(j.variables) }),
      cacheDeclared: Array.isArray(cache) ? cache.length > 0 : Boolean(cache && Object.keys(obj(cache)).length),
      retry: retryOf(pick('retry')),
    });
  }
  if (!jobs.length)
    return { ...base, includes, error: includes ? 'no jobs in this file (they come from include:)' : 'no jobs' };
  return { ...base, jobs, includes };
}

/** Reads the CI file from a local checkout, or null. */
export function loadGitlabLocal(root: string, ciPath: string, mergeRequests: boolean): Workflows | null {
  const full = path.join(root, ciPath);
  try {
    const st = statSync(full);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    return { source: 'local checkout', files: [parseGitlabCi(ciPath, readFileSync(full, 'utf8'), { mergeRequests })] };
  } catch {
    return null;
  }
}

/** Reads the CI file through the API at a commit, so it matches the pipelines being measured. */
export async function loadGitlabRemote(
  client: Client,
  host: string,
  project: string,
  ref: string,
  ciPath: string,
  mergeRequests: boolean,
): Promise<Workflows> {
  const text = await client.text(
    `projects/${projectId(project)}/repository/files/${encodeURIComponent(ciPath)}/raw?ref=${encodeURIComponent(ref)}`,
    { immutable: true },
  );
  const parsed =
    text.length > MAX_BYTES
      ? { ...parseGitlabCi(ciPath, '', { mergeRequests }), error: 'too large' }
      : parseGitlabCi(ciPath, text, { mergeRequests });
  return { source: `${host} at ${ref.slice(0, 7)}`, files: [parsed] };
}
