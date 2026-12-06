import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { VERSION } from '../src/audit.js';
import type { FetchLike } from '../src/github.js';
import { main } from '../src/main.js';
import { loadFixture, makeFixture, respond, serveFixture, type Fixture } from './helpers.js';

const TOKEN = 'ghp_TOKENtokenTOKENtoken0123456789abcd';
const env = { GITHUB_TOKEN: TOKEN };
type Exec = (cmd: string, args: string[]) => string;
const noExec: Exec = () => '';
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

async function run(argv: string[], fetch: FetchLike, extra: { env?: NodeJS.ProcessEnv; exec?: Exec } = {}) {
  let out = '';
  let err = '';
  const code = await main(argv, {
    fetch,
    env: extra.env ?? env,
    exec: extra.exec ?? noExec,
    cacheDir: null,
    sleep: async () => {},
    stdout: (s) => void (out += s),
    stderr: (s) => void (err += s),
  });
  return { code, out, err };
}

/** Steps a contributor controls in a fork pull request, named to attack terminals and reports. */
const HOSTILE =
  'Run tests \u001b[2J\u001b]8;;https://evil.example\u0007click\u001b]8;;\u0007 \u009b31m @admin [x](https://evil.example) <img src=x>';

const job = (name: string, run = 10) => ({
  name,
  wait: 1,
  steps: [
    ['Set up job', 2],
    ['Install dependencies', 6],
    [HOSTILE, run],
  ] as [string, number][],
});

const fixture: Fixture = makeFixture(
  [
    { jobs: [job('lint'), job(`test \u001b[31mred`, 70)] },
    { id: 9, attempt: 2, jobs: [job('lint'), job(`test \u001b[31mred`, 65)] },
    { event: 'push', jobs: [job('lint'), job(`test \u001b[31mred`, 50)] },
  ],
  { private: true },
);

describe('cipulse audit', () => {
  it('prints the pretty report and exits 1 on a FAIL finding', async () => {
    const { code, out, err } = await run(['o/r', '--workflow', 'ci.yml', '--runs', '10'], serveFixture(fixture).fetch);
    expect(err).toBe('');
    expect(code).toBe(1);
    expect(out).toContain('cipulse');
    expect(out).toContain('Whole run');
    expect(out).toContain('Slowest job, step by step');
    expect(out).toContain('Estimated bill');
    expect(out).toContain('flaky/rerun-green');
  });

  it('honours --fail-on never and warn', async () => {
    const f = serveFixture(fixture).fetch;
    expect((await run(['o/r', '--fail-on', 'never'], f)).code).toBe(0);
    const clean = makeFixture([{ jobs: [{ name: 'a', steps: [['Run x', 5]] }] }]);
    expect((await run(['o/r', '--fail-on', 'warn'], serveFixture(clean).fetch)).code).toBe(0);
    expect((await run(['o/r', '--fail-on', 'fail'], serveFixture(clean).fetch)).code).toBe(0);
  });

  it('writes JSON with --json and to a file with --output', async () => {
    const f = serveFixture(fixture).fetch;
    const { out } = await run(['o/r', '--json', '--fail-on', 'never'], f);
    const r = JSON.parse(out) as { tool: string; window: { runs: number }; findings: unknown[]; runs: unknown[] };
    expect(r.tool).toBe('cipulse');
    expect(r.window.runs).toBe(3);
    expect(r.runs).toHaveLength(3);

    const dir = mkdtempSync(path.join(os.tmpdir(), 'cipulse-out-'));
    dirs.push(dir);
    const file = path.join(dir, 'r.json');
    const res = await run(['o/r', '-f', 'json', '-o', file], f);
    expect(res.out).toMatch(/report for o\/r written to/);
    expect(JSON.parse(readFileSync(file, 'utf8')).repo).toBe('o/r');
  });

  it('asks only api.github.com, with the workflow and window it was given', async () => {
    const s = serveFixture(fixture);
    await run(['o/r', '-w', 'ci.yml', '-n', '2'], s.fetch);
    expect(s.calls.every((u) => u.startsWith('https://api.github.com/'))).toBe(true);
    expect(s.calls[1]).toBe(
      'https://api.github.com/repos/o/r/actions/workflows/ci.yml/runs?per_page=100&status=completed',
    );
    expect(s.calls.filter((u) => u.includes('/jobs'))).toHaveLength(2);
  });

  it('uses the origin remote when no repo is given', async () => {
    const s = serveFixture(fixture);
    const exec = (cmd: string) => (cmd === 'git' ? 'https://github.com/me/mine.git' : '');
    await run(['--fail-on', 'never'], s.fetch, { exec });
    expect(s.calls[0]).toBe('https://api.github.com/repos/me/mine');
  });

  it('lists rules without a token or network', async () => {
    const { code, out } = await run(
      ['--list-rules'],
      async () => {
        throw new Error('no network');
      },
      { env: {} },
    );
    expect(code).toBe(0);
    expect(out).toContain('budget/pr-p50');
    expect(out).toContain('flaky/same-sha-flip');
  });
});

describe('exit code 2: usage and auth errors', () => {
  const f = serveFixture(fixture).fetch;
  it.each([
    [['not a repo']],
    [['o/r', '--runs', '0']],
    [['o/r', '--runs', 'many']],
    [['o/r', '--workflow', '../x.yml']],
    [['o/r', '--format', 'xml']],
    [['o/r', '--no-such-flag']],
  ])('%j', async (argv) => {
    const { code, err } = await run(argv, f);
    expect(code).toBe(2);
    expect(err).not.toBe('');
  });

  it('without a token', async () => {
    const { code, err } = await run(['o/r'], f, { env: {} });
    expect(code).toBe(2);
    expect(err).toMatch(/No GitHub token/);
  });

  it('on a repository it cannot read', async () => {
    const { code, err } = await run(['o/r'], async () => respond(404, { message: 'Not Found' }));
    expect(code).toBe(2);
    expect(err).toMatch(/does not exist, or the token cannot read it/);
  });

  it('when the window has no completed runs', async () => {
    const empty = makeFixture([]);
    const { code, err } = await run(['o/r'], serveFixture(empty).fetch);
    expect(code).toBe(2);
    expect(err).toMatch(/No completed runs/);
  });

  it('--help and --version exit 0', async () => {
    expect((await run(['--help'], f)).code).toBe(0);
    const v = await run(['--version'], f);
    expect(v.code).toBe(0);
    expect(v.out.trim()).toBe(VERSION);
  });
});

describe('the token never appears in any output', () => {
  const cases: [string, FetchLike][] = [
    ['a 401 that echoes it', async () => respond(401, { message: `Bad credentials: ${TOKEN}` })],
    ['a 403 that echoes it', async () => respond(403, { message: `Resource not accessible by ${TOKEN}` })],
    ['a 500 page that echoes it', async () => respond(500, `<html>${TOKEN}</html>`)],
    [
      'a network error that echoes it',
      async () => {
        throw new Error(`connect ECONNREFUSED Authorization: Bearer ${TOKEN}`);
      },
    ],
    [
      'an unexpected crash that echoes it',
      async () => {
        throw new TypeError(`boom ${TOKEN}`);
      },
    ],
  ];
  it.each(cases)('%s', async (_name, fetch) => {
    const { code, out, err } = await run(['o/r'], fetch);
    expect(code).toBe(2);
    expect(out + err).not.toContain(TOKEN);
    expect(out + err).not.toContain(TOKEN.slice(4, 20));
  });

  it('in a successful report, pretty or JSON', async () => {
    const f = serveFixture(fixture).fetch;
    for (const argv of [
      ['o/r', '-v'],
      ['o/r', '--json'],
    ]) {
      const { out, err } = await run(argv, f);
      expect(out + err).not.toContain(TOKEN);
    }
  });
});

describe('hostile job and step names', () => {
  it('reach the terminal without escape sequences', async () => {
    const { out } = await run(['o/r', '-v'], serveFixture(fixture).fetch);
    // eslint-disable-next-line no-control-regex
    expect(out).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
    expect(out).toContain('test ?[31mred');
  });

  it('stay inert in JSON: no raw control characters', async () => {
    const { out } = await run(['o/r', '--json'], serveFixture(fixture).fetch);
    // eslint-disable-next-line no-control-regex
    expect(out).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
    const parsed = JSON.parse(out) as { jobs: { name: string }[] };
    expect(parsed.jobs.map((j) => j.name)).toContain('test \u001b[31mred'); // data kept exact, only escaped
  });
});

describe('reporter snapshots', () => {
  const fx = loadFixture('small');
  const stable = (s: string) => s.replaceAll(VERSION, '<version>');

  it('pretty', async () => {
    const { out } = await run(['techvaness/Claude-Code-Wrap', '-v', '--fail-on', 'never'], serveFixture(fx).fetch);
    expect(stable(out)).toMatchSnapshot();
  });

  it('json', async () => {
    const { out } = await run(['techvaness/Claude-Code-Wrap', '--json', '--fail-on', 'never'], serveFixture(fx).fetch);
    const r = JSON.parse(out) as Record<string, unknown>;
    delete r.runs; // covered by the parity and rule tests; keeps the snapshot readable
    expect(stable(JSON.stringify(r, null, 2))).toMatchSnapshot();
  });
});
