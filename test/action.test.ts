import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { commandData, issueMarker, runAction } from '../src/action.js';
import type { FetchLike } from '../src/github.js';
import { makeFixture, serveFixture, type Fixture, type RunSpec } from './helpers.js';

const TOKEN = 'ghp_actiontokenactiontoken1234567890';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

interface StoredIssue {
  number: number;
  title: string;
  body: string;
  state: string;
  comments: string[];
}

/** serveFixture plus an in-memory issue tracker, recording every write. */
function server(fx: Fixture, opts: { issues?: StoredIssue[]; denyWrites?: boolean } = {}) {
  const base = serveFixture(fx);
  const issues = opts.issues ?? [];
  const writes: { method: string; path: string; body: Record<string, unknown> }[] = [];
  const ok = (status: number, body: unknown) => ({
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  });
  const fetch: FetchLike = async (url, init) => {
    const u = new URL(url);
    const p = u.pathname;
    const method = init.method ?? 'GET';
    if (method !== 'GET') {
      const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
      writes.push({ method, path: p, body });
      if (opts.denyWrites) return ok(403, { message: 'Resource not accessible by integration' });
      let m: RegExpExecArray | null;
      if (method === 'POST' && /\/issues$/.test(p)) {
        const made = {
          number: 100 + issues.length,
          title: String(body.title),
          body: String(body.body),
          state: 'open',
          comments: [],
        };
        issues.push(made);
        return ok(201, made);
      }
      if ((m = /\/issues\/(\d+)\/comments$/.exec(p))) {
        issues.find((i) => i.number === Number(m![1]))!.comments.push(String(body.body));
        return ok(201, {});
      }
      if ((m = /\/issues\/(\d+)$/.exec(p))) {
        const i = issues.find((x) => x.number === Number(m![1]))!;
        Object.assign(i, body);
        return ok(200, i);
      }
      return ok(404, { message: 'Not Found' });
    }
    if (/^\/repos\/[^/]+\/[^/]+\/issues$/.test(p)) {
      return ok(
        200,
        issues.filter((i) => i.state === 'open'),
      );
    }
    return base.fetch(url, init);
  };
  return { fetch, issues, writes };
}

function workspace() {
  const d = mkdtempSync(path.join(os.tmpdir(), 'cipulse-action-'));
  dirs.push(d);
  const summary = path.join(d, 'summary.md');
  const output = path.join(d, 'output.txt');
  writeFileSync(summary, '');
  writeFileSync(output, '');
  return { d, summary, output };
}

async function act(fetch: FetchLike, inputs: Record<string, string> = {}) {
  const ws = workspace();
  const env: NodeJS.ProcessEnv = {
    INPUT_TOKEN: TOKEN,
    GITHUB_REPOSITORY: 'o/r',
    GITHUB_STEP_SUMMARY: ws.summary,
    GITHUB_OUTPUT: ws.output,
    RUNNER_TEMP: ws.d,
    GITHUB_WORKSPACE: ws.d,
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_RUN_ID: '42',
  };
  for (const [k, v] of Object.entries(inputs)) env[`INPUT_${k.toUpperCase()}`] = v;
  let log = '';
  const code = await runAction({ env, fetch, exec: () => '', sleep: async () => {}, stdout: (s) => void (log += s) });
  const outputs = Object.fromEntries(
    readFileSync(ws.output, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
  return { code, log, summary: readFileSync(ws.summary, 'utf8'), outputs, dir: ws.d };
}

/** Pull request runs whose result takes `secs` seconds. */
const slow = (secs: number, n = 4): Fixture =>
  makeFixture(
    Array.from({ length: n }, (_, i): RunSpec => ({
      at: i * 900,
      jobs: [{ name: 'test', steps: [['Run npm test', secs]] }],
    })),
  );

describe('the GitHub Action', () => {
  it('writes the summary, the outputs and the annotations, and passes by default', async () => {
    const s = server(slow(100));
    const { code, log, summary, outputs } = await act(s.fetch, { issue: 'never' });
    expect(code).toBe(0);
    expect(summary).toContain('## cipulse: o/r');
    expect(outputs).toMatchObject({ fails: '2', warns: '0', 'pr-p50': '100', 'pr-p95': '100', issue: '' });
    expect(readFileSync(outputs['report-json']!, 'utf8')).toContain('"tool": "cipulse"');
    expect(readFileSync(outputs['report-html']!, 'utf8')).toContain('<!doctype html>');
    expect(log).toContain('::error title=cipulse budget/pr-p50::A pull request waits 1m 40s');
    expect(s.writes).toEqual([]);
  });

  it('fails the step at or above fail-on', async () => {
    expect((await act(server(slow(100)).fetch, { issue: 'never', 'fail-on': 'fail' })).code).toBe(1);
    expect((await act(server(slow(20)).fetch, { issue: 'never', 'fail-on': 'fail' })).code).toBe(0);
  });

  it('opens one issue when p95 drifts past 1.5x the budget, then updates the same one', async () => {
    const s = server(slow(200));
    const first = await act(s.fetch);
    expect(first.outputs.issue).toBe('100');
    expect(s.issues).toHaveLength(1);
    expect(s.issues[0]!.title).toBe('CI is slow: pull request p95 is 3m 20s, over 1.5x the 2m 00s budget');
    expect(s.issues[0]!.body).toContain(issueMarker(undefined));
    expect(s.issues[0]!.body).toContain('https://github.com/o/r/actions/runs/42');
    const second = await act(s.fetch);
    expect(second.outputs.issue).toBe('100');
    expect(s.issues).toHaveLength(1);
    expect(s.writes.map((w) => w.method)).toEqual(['POST', 'PATCH']);
  });

  it('does not open an issue for a p95 only a little over budget', async () => {
    const s = server(slow(150));
    await act(s.fetch);
    expect(s.writes).toEqual([]);
  });

  it('closes the issue with a comment once p95 is no longer far over budget', async () => {
    const s = server(slow(30), {
      issues: [{ number: 7, title: 'CI is slow', body: `${issueMarker(undefined)}\nold`, state: 'open', comments: [] }],
    });
    const { outputs, log } = await act(s.fetch);
    expect(outputs.issue).toBe('7');
    expect(s.issues[0]!.state).toBe('closed');
    expect(s.issues[0]!.comments[0]).toBe(
      'The pull request p95 is down to 30s, no longer more than 50% over its 2m 00s budget. Closed by the cipulse action ([run](https://github.com/o/r/actions/runs/42)).',
    );
    expect(log).toContain('closed issue #7');
  });

  it('keeps one issue per workflow', async () => {
    const s = server(slow(200), {
      issues: [{ number: 7, title: 'other', body: `${issueMarker('deploy.yml')}\nold`, state: 'open', comments: [] }],
    });
    await act(s.fetch, { workflow: 'ci.yml' });
    expect(s.issues.map((i) => i.number)).toEqual([7, 101]);
    expect(s.issues[1]!.title).toContain('CI is slow (ci.yml)');
  });

  it('issue: fail opens on any FAIL finding, and closes when none fails', async () => {
    const s = server(slow(100));
    await act(s.fetch, { issue: 'fail' });
    expect(s.issues[0]!.title).toBe('CI audit: 2 failing findings');
    expect(s.issues[0]!.body).toContain('closes itself once no finding fails.');
    const fixed = server(slow(20), { issues: s.issues });
    await act(fixed.fetch, { issue: 'fail' });
    expect(s.issues[0]!.state).toBe('closed');
    expect(s.issues[0]!.comments[0]).toMatch(/^No finding fails any more\./);
  });

  it('warns, and still passes, when the token cannot write issues', async () => {
    const s = server(slow(200), { denyWrites: true });
    const { code, log } = await act(s.fetch);
    expect(code).toBe(0);
    expect(log).toContain('::warning title=cipulse issue::Could not open or update the issue');
    expect(log).toContain('issues: write');
    expect(log).not.toContain(TOKEN);
  });

  it('leaves the issue alone when no run ran a step', async () => {
    const fx = makeFixture([{ jobs: [{ name: 'test', steps: [] }] }]);
    const s = server(fx, {
      issues: [{ number: 7, title: 'CI is slow', body: `${issueMarker(undefined)}\nold`, state: 'open', comments: [] }],
    });
    await act(s.fetch);
    expect(s.writes).toEqual([]);
  });

  it.each([
    [{ runs: 'lots' }, /Input runs must be a whole number/],
    [{ 'fail-on': 'sometimes' }, /Input fail-on must be one of fail, warn, never/],
    [{ issue: 'yes' }, /Input issue must be one of drift, fail, never/],
    [{ summary: 'maybe' }, /Input summary must be true or false/],
    [{ repo: 'not a repo' }, /Input repo must be owner\/repo/],
    [{ workflow: '../../etc/passwd' }, /workflow/i],
  ])('rejects bad input %j with an error annotation', async (inputs, msg) => {
    const { code, log } = await act(server(slow(30)).fetch, inputs);
    expect(code).toBe(1);
    expect(log).toMatch(/^::error title=cipulse::/m);
    expect(log).toMatch(msg);
  });

  it('never prints the token, even when GitHub rejects it', async () => {
    const fetch: FetchLike = async () => ({
      status: 401,
      headers: { get: () => null },
      text: async () => `{"message":"Bad credentials ${TOKEN}"}`,
    });
    const { code, log } = await act(fetch);
    expect(code).toBe(1);
    expect(log).toContain('::error title=cipulse::api.github.com rejected the token');
    expect(log).not.toContain(TOKEN);
  });

  it('keeps hostile job names from forging workflow commands or markup', async () => {
    const evil = 'x\n::error::forged %0A <img src=x onerror=alert(1)>';
    const fx = makeFixture(
      Array.from({ length: 3 }, () => ({ jobs: [{ name: evil, steps: [['Run it', 200]] as [string, number][] }] })),
    );
    const s = server(fx);
    const { log } = await act(s.fetch);
    expect(log.split('\n').filter((l) => l.startsWith('::error::'))).toEqual([]);
    expect(s.issues[0]!.body).not.toContain('<img');
  });

  it('escapes workflow command data', () => {
    expect(commandData('50%\r\nnext')).toBe('50%25%0D%0Anext');
  });
});

describe('action.yml', () => {
  const meta = parse(readFileSync(path.join(root, 'action.yml'), 'utf8')) as {
    name: string;
    description: string;
    inputs: Record<string, { default?: string }>;
    outputs: Record<string, unknown>;
    runs: { using: string; main: string };
  };
  const source = readFileSync(path.join(root, 'src', 'action.ts'), 'utf8');

  it('runs the committed bundle on node24', () => {
    expect(meta.runs).toEqual({ using: 'node24', main: 'action/index.js' });
    expect(readFileSync(path.join(root, meta.runs.main), 'utf8')).toContain('runAction');
  });

  it('declares exactly the inputs the code reads', () => {
    const read = new Set([...source.matchAll(/(?:input|choice<\w+>|bool)\(env, '([a-z-]+)'/g)].map((m) => m[1]));
    expect(new Set(Object.keys(meta.inputs))).toEqual(read);
  });

  it('declares exactly the outputs the code writes', () => {
    const block = /const outputs: Record<string, string> = \{([\s\S]*?)\};/.exec(source)![1]!;
    const written = [...block.matchAll(/^\s*'?([a-z0-9-]+)'?:/gm)].map((m) => m[1]);
    expect(Object.keys(meta.outputs).sort()).toEqual(written.sort());
  });

  it('fits the Marketplace limits', () => {
    expect(meta.description.length).toBeLessThanOrEqual(125);
    expect(meta.name).toMatch(/^[\w .-]+$/);
  });
});
