import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ApiRun } from '../src/collect.js';
import type { FetchLike } from '../src/github.js';
import type { ApiJob } from '../src/split.js';

export interface Fixture {
  source: string;
  workflow: string | null;
  repo: { private: boolean };
  runs: ApiRun[];
  /** Keyed `runId/attempt`. */
  jobs: Record<string, ApiJob[]>;
  attempts: Record<string, { conclusion: string | null }>;
  /** Commit SHA to committer date, for `compare` points. */
  commits?: Record<string, string>;
  /** Workflow file name to YAML text, served through the contents API. */
  workflows?: Record<string, string>;
}

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

export function loadFixture(name: string): Fixture {
  return JSON.parse(readFileSync(path.join(dir, `${name}.json`), 'utf8')) as Fixture;
}

export interface Served {
  fetch: FetchLike;
  /** Every URL requested, in order. */
  calls: string[];
  /** Every header set sent, in order. */
  headers: Record<string, string>[];
}

function respond(status: number, body: unknown, headers: Record<string, string> = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    headers: { get: (n: string) => lower[n.toLowerCase()] ?? null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

/** A fetch that answers from a fixture the way api.github.com would, with 100-item pages and Link headers. */
export function serveFixture(fx: Fixture, pageSize = 100): Served {
  const calls: string[] = [];
  const headers: Record<string, string>[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push(url);
    headers.push(init.headers);
    const u = new URL(url);
    const p = u.pathname;
    const page = Number(u.searchParams.get('page') ?? '1');
    const paged = (key: string, items: unknown[]) => {
      const slice = items.slice((page - 1) * pageSize, page * pageSize);
      const next = new URL(url);
      next.searchParams.set('page', String(page + 1));
      const link = page * pageSize < items.length ? { link: `<${next.toString()}>; rel="next"` } : undefined;
      return respond(200, { total_count: items.length, [key]: slice }, link);
    };
    let m: RegExpExecArray | null;
    if ((m = /^\/repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/.exec(p))) {
      const jobs = fx.jobs[`${m[1]}/${m[2]}`];
      return jobs ? paged('jobs', jobs) : respond(404, { message: 'Not Found' });
    }
    if ((m = /^\/repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)\/attempts\/(\d+)$/.exec(p))) {
      const a = fx.attempts[`${m[1]}/${m[2]}`];
      return a ? respond(200, a) : respond(404, { message: 'Not Found' });
    }
    if (/^\/repos\/[^/]+\/[^/]+\/actions\/(workflows\/[^/]+\/)?runs$/.test(p)) {
      // GitHub's `created` filter, in the two forms cipulse sends: `<ISO` and `>=ISO`.
      const created = u.searchParams.get('created');
      const cm = created ? /^(<|>=)(.+)$/.exec(created) : null;
      const runs = cm
        ? fx.runs.filter((r) =>
            cm[1] === '<'
              ? Date.parse(r.created_at) < Date.parse(cm[2]!)
              : Date.parse(r.created_at) >= Date.parse(cm[2]!),
          )
        : fx.runs;
      return paged('workflow_runs', runs);
    }
    if ((m = /^\/repos\/[^/]+\/[^/]+\/commits\/([0-9a-f]+)$/i.exec(p))) {
      const hit = Object.entries(fx.commits ?? {}).find(([sha]) => sha.startsWith(m![1]!.toLowerCase()));
      return hit
        ? respond(200, { sha: hit[0], commit: { committer: { date: hit[1] } } })
        : respond(404, { message: 'Not Found' });
    }
    if (/^\/repos\/[^/]+\/[^/]+\/contents\/\.github\/workflows$/.test(p)) {
      const files = Object.keys(fx.workflows ?? {});
      if (!files.length) return respond(404, { message: 'Not Found' });
      return respond(
        200,
        files.map((name) => ({
          name,
          path: `.github/workflows/${name}`,
          type: 'file',
          size: fx.workflows![name]!.length,
        })),
      );
    }
    if ((m = /^\/repos\/[^/]+\/[^/]+\/contents\/\.github\/workflows\/([^/]+)$/.exec(p))) {
      const text = fx.workflows?.[decodeURIComponent(m[1]!)];
      return text === undefined
        ? respond(404, { message: 'Not Found' })
        : respond(200, { encoding: 'base64', content: Buffer.from(text).toString('base64') });
    }
    if (/^\/repos\/[^/]+\/[^/]+$/.test(p)) return respond(200, fx.repo);
    return respond(404, { message: 'Not Found' });
  };
  return { fetch, calls, headers };
}

export { respond };

const T0 = Date.parse('2026-12-01T10:00:00Z');
const iso = (s: number) => new Date(T0 + s * 1000).toISOString().replace('.000Z', 'Z');

export interface JobSpec {
  name: string;
  /** Seconds after the run was created. */
  created?: number;
  wait?: number;
  /** [step name, seconds] in order. */
  steps?: [string, number][];
  conclusion?: string;
  labels?: string[];
}

let nextId = 1000;

/** Builds an API job whose timestamps add up: created, waits, then runs each step back to back. */
export function apiJob(spec: JobSpec, runOffset = 0): ApiJob {
  const created = runOffset + (spec.created ?? 0);
  const started = created + (spec.wait ?? 0);
  let t = started;
  const steps = (spec.steps ?? []).map(([name, d], i) => {
    const s = { name, number: i + 1, conclusion: 'success', started_at: iso(t), completed_at: iso(t + d) };
    t += d;
    return s;
  });
  return {
    id: nextId++,
    name: spec.name,
    status: 'completed',
    conclusion: spec.conclusion ?? 'success',
    created_at: iso(created),
    started_at: iso(started),
    completed_at: iso(t),
    labels: spec.labels ?? ['ubuntu-latest'],
    steps,
  };
}

export interface RunSpec {
  id?: number;
  event?: string;
  conclusion?: string;
  attempt?: number;
  sha?: string;
  workflowId?: number;
  /** Seconds after T0. */
  at?: number;
  jobs: JobSpec[];
}

/** A whole fixture from short run specs, for rule tests that need exact numbers. */
export function makeFixture(
  specs: RunSpec[],
  opts: { private?: boolean; previous?: Record<number, string> } = {},
): Fixture {
  const fx: Fixture = {
    source: 'synthetic',
    workflow: null,
    repo: { private: opts.private ?? true },
    runs: [],
    jobs: {},
    attempts: {},
  };
  specs.forEach((s, i) => {
    const id = s.id ?? 1 + i;
    const at = s.at ?? i * 600;
    const attempt = s.attempt ?? 1;
    fx.runs.push({
      id,
      name: 'CI',
      workflow_id: s.workflowId ?? 7,
      run_attempt: attempt,
      event: s.event ?? 'pull_request',
      status: 'completed',
      conclusion: s.conclusion ?? 'success',
      created_at: iso(at),
      head_sha: s.sha ?? `sha${id}`.padEnd(40, '0'),
      head_branch: 'feature',
    });
    fx.jobs[`${id}/${attempt}`] = s.jobs.map((j) => apiJob(j, at));
    if (attempt > 1) fx.attempts[`${id}/${attempt - 1}`] = { conclusion: opts.previous?.[id] ?? 'failure' };
  });
  fx.runs.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return fx;
}
