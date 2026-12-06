import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { change, code, escape } from '../src/reporters/markdown.js';
import type { FetchLike } from '../src/github.js';
import { main } from '../src/main.js';
import { makeFixture, serveFixture, type Fixture, type JobSpec } from './helpers.js';

const env = { GITHUB_TOKEN: 'ghp_testtokentesttokentesttoken12345' };

async function run(argv: string[], fetch: FetchLike) {
  let out = '';
  let err = '';
  const code = await main(argv, {
    fetch,
    env,
    exec: () => '',
    cacheDir: null,
    sleep: async () => {},
    stdout: (s) => void (out += s),
    stderr: (s) => void (err += s),
  });
  return { code, out, err };
}

const job = (name: string, install: number, test: number): JobSpec => ({
  name,
  wait: 2,
  steps: [
    ['Set up job', 1],
    ['Run npm ci', install],
    ['Run npm test', test],
  ],
});

/** 12 slow runs, then a cache lands at 2026-12-01T16:00Z, then 12 fast runs. */
function history(): Fixture {
  const specs = [
    ...Array.from({ length: 12 }, (_, i) => ({ at: i * 1800, jobs: [job('lint', 45, 10), job('test', 45, 40)] })),
    ...Array.from({ length: 12 }, (_, i) => ({
      at: 7 * 3600 + i * 1800,
      jobs: [job('lint', 6, 10), job('test', 6, 40)],
    })),
  ];
  const fx = makeFixture(specs);
  fx.commits = { abcdef1234567890abcdef1234567890abcdef12: '2026-12-01T16:00:00Z' };
  return fx;
}

describe('cipulse compare', () => {
  it('shows the before and after numbers in the terminal', async () => {
    const { code, out, err } = await run(
      ['compare', 'o/r', '--before', '2026-12-01T16:00:00Z'],
      serveFixture(history()).fetch,
    );
    expect(err).toBe('');
    expect(code).toBe(0);
    expect(out).toContain('cipulse compare');
    expect(out).toMatch(/Worst setup p50\s+46s\s+7s\s+-39s \(-85%\)/);
    expect(out).toMatch(/test\s+1m 26s\s+47s\s+-39s/);
  });

  it('takes a commit as the point, and requests the windows with the created filter', async () => {
    const s = serveFixture(history());
    const { out } = await run(['compare', 'o/r', '--after', 'abcdef1', '--json'], s.fetch);
    const c = JSON.parse(out) as {
      kind: string;
      points: { after: { kind: string; at: string } };
      before: { window: { measured: number } };
    };
    expect(c.kind).toBe('compare');
    expect(c.points.after).toMatchObject({ kind: 'commit', at: '2026-12-01T16:00:00.000Z' });
    expect(c.before.window.measured).toBe(12);
    expect(s.calls.some((u) => u.includes('created=%3C2026-12-01T16%3A00%3A00.000Z'))).toBe(true);
    expect(s.calls.some((u) => u.includes('created=%3E%3D2026-12-01T16%3A00%3A00.000Z'))).toBe(true);
  });

  it('writes the markdown table a speed-up PR needs', async () => {
    const { out } = await run(
      ['compare', 'o/r', '--before', '2026-12-01T16:00:00Z', '--markdown'],
      serveFixture(history()).fetch,
    );
    expect(out).toContain('## CI before and after: o/r');
    expect(out).toContain('| Worst setup p50 | 46s | 7s | -39s (-85%) ⬇️ |');
    expect(out).toContain('- [ ] Nothing is checked less');
  });

  it('notes small windows and jobs that changed', async () => {
    const fx = makeFixture([
      { at: 0, jobs: [job('lint', 45, 10), job('e2e', 45, 10)] },
      { at: 7 * 3600, jobs: [job('lint', 6, 10)] },
    ]);
    const { out } = await run(['compare', 'o/r', '--before', '2026-12-01T16:00:00Z'], serveFixture(fx).fetch);
    expect(out).toContain('p95 is not meaningful yet');
    expect(out).toContain('-e2e');
  });

  it.each([
    [['compare', 'o/r'], /needs --before, --after/],
    [['compare', 'o/r', '--before', 'yesterday'], /Not a date/],
    [['compare', 'o/r', '--before', '2026-12-02', '--after', '2026-12-01'], /must not be later/],
    [['compare', 'o/r', '--before', '2020-01-01'], /No completed runs before/],
    [['compare', 'o/r', '--after', 'fffffff'], /Not found/],
  ])('%j is a usage error', async (argv, msg) => {
    const { code, err } = await run(argv, serveFixture(history()).fetch);
    expect(code).toBe(2);
    expect(err).toMatch(msg);
  });
});

describe('change()', () => {
  it('formats signed changes with a share', () => {
    expect(change({ label: '', before: 100, after: 40, change: -60, ratio: -0.6, unit: 'seconds' })).toBe(
      '-1m 00s (-60%)',
    );
    expect(change({ label: '', before: 1, after: 2, change: 1, ratio: 1, unit: 'count' })).toBe('+1 (+100%)');
    expect(change({ label: '', before: 0, after: 0, change: 0, ratio: null, unit: 'count' })).toBe('no change');
    expect(change({ label: '', before: null, after: 3, change: null, ratio: null, unit: 'seconds' })).toBe('-');
  });
});

const HOSTILE = 'x [click](https://evil.example) <img src=x onerror=alert(1)> @admin `tick` | pipe \u001b[31m';

describe('markdown escaping', () => {
  it('neutralises links, HTML, mentions, pipes and escapes', () => {
    const e = escape(HOSTILE);
    expect(e).not.toContain('](https://');
    expect(e).not.toContain('<img');
    expect(e).not.toMatch(/@admin/);
    expect(e).not.toContain('\u001b');
    expect(e).toContain('\\|');
  });
  it('keeps a code span closed even with backticks inside', () => {
    expect(code('a`b')).toBe('`` a`b ``');
    expect(code('plain')).toBe('`plain`');
  });
});

describe('audit --markdown and --html', () => {
  const fx = makeFixture(
    Array.from({ length: 3 }, () => ({
      jobs: [
        {
          name: HOSTILE,
          steps: [
            ['Set up job', 1],
            [HOSTILE, 70],
          ] as [string, number][],
        },
      ],
    })),
  );

  it('markdown carries the tables and no live markup from job names', async () => {
    const { out } = await run(['o/r', '--markdown', '--fail-on', 'never'], serveFixture(fx).fetch);
    expect(out).toContain('## cipulse: o/r');
    expect(out).toContain('| Trigger | Runs | p50 | p95 |');
    expect(out).toContain('budget/slowest-job');
    expect(out).not.toContain('](https://evil');
    expect(out).not.toContain('<img');
    expect(out).not.toMatch(/@admin/);
    // eslint-disable-next-line no-control-regex
    expect(out).not.toMatch(/[\u0000-\u0008\u000b-\u001f]/);
  });

  it('html is self-contained, allows only its own script by hash, and embeds names inertly', async () => {
    const { out } = await run(['o/r', '--html', '--fail-on', 'never'], serveFixture(fx).fetch);
    const csp = /script-src 'sha256-([^']+)'/.exec(out);
    expect(csp).not.toBeNull();
    const scripts = [...out.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    expect(scripts).toHaveLength(1);
    expect(createHash('sha256').update(scripts[0]!).digest('base64')).toBe(csp![1]);
    expect(out).not.toContain("unsafe-inline'; img");
    expect(out).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(out).not.toContain('<img');
    expect(out).not.toMatch(/https?:\/\/(?!github\.com|evil\.example)/); // nothing fetched from anywhere
    const data = /<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(out)![1]!;
    expect(JSON.parse(data).report.jobs[0].name).toBe(HOSTILE);
    expect(JSON.parse(data).report.runs).toBeUndefined();
  });
});

describe('workflow files through the API', () => {
  const withYaml = (yaml: string): Fixture => {
    const fx = makeFixture(
      Array.from({ length: 3 }, () => ({ jobs: [{ name: 'test', steps: [['Run npm test', 10]] }] })),
    );
    fx.workflows = { 'ci.yml': yaml };
    return fx;
  };

  it('reads them at the newest run commit and applies the honesty rules', async () => {
    const s = serveFixture(
      withYaml('on: push\njobs:\n  test:\n    steps:\n      - run: npm test\n        continue-on-error: true\n'),
    );
    const { code, out } = await run(['o/r', '-w', 'ci.yml'], s.fetch);
    expect(code).toBe(1);
    expect(out).toContain('honesty/continue-on-error');
    const newest = makeFixture([]).runs; // placeholder to keep types happy
    void newest;
    expect(s.calls.some((u) => /contents\/\.github\/workflows\?ref=sha3/.test(u))).toBe(true);
  });

  it('--no-workflows skips them', async () => {
    const s = serveFixture(
      withYaml('on: push\njobs:\n  test:\n    steps:\n      - run: npm test\n        continue-on-error: true\n'),
    );
    const { out } = await run(['o/r', '-w', 'ci.yml', '--no-workflows'], s.fetch);
    expect(out).not.toContain('honesty/continue-on-error');
    expect(s.calls.some((u) => u.includes('/contents/'))).toBe(false);
  });

  it('carries on without them when the contents API refuses', async () => {
    const fx = makeFixture([{ jobs: [{ name: 'test', steps: [['Run npm test', 10]] }] }]);
    const { code, err } = await run(['o/r', '--fail-on', 'never'], serveFixture(fx).fetch);
    expect(code).toBe(0);
    expect(err).toBe('');
  });
});
