import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildReport } from '../src/audit.js';
import { toRun } from '../src/collect.js';
import type { Finding, Report } from '../src/types.js';
import { jobNamePattern, loadLocal, parseWorkflow, type Workflows } from '../src/workflows.js';
import { makeFixture, type RunSpec } from './helpers.js';

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function wf(yaml: string, file = 'ci.yml'): Workflows {
  return { source: 'test', files: [parseWorkflow(file, yaml)] };
}

function audit(
  workflows: Workflows | null,
  specs: RunSpec[] = [{ jobs: [{ name: 'test', steps: [['Run npm test', 10]] }] }],
): Report {
  const fx = makeFixture(specs);
  const runs = fx.runs.map((r) => toRun(r, fx.jobs[`${r.id}/${r.run_attempt}`] ?? []));
  return buildReport({ repo: 'o/r', workflow: 'ci.yml', runs, publicRepo: false, workflows });
}

const of = (r: Report, id: string): Finding[] => r.findings.filter((f) => f.id === id);

describe('parseWorkflow', () => {
  it('reads events, concurrency, jobs, steps and the labels GitHub shows', () => {
    const w = parseWorkflow(
      'ci.yml',
      `
name: CI
on:
  pull_request:
  push: { branches: [main] }
concurrency: { group: ci, cancel-in-progress: true }
jobs:
  test:
    name: Node \${{ matrix.node }}
    strategy: { matrix: { node: [20, 22] } }
    needs: [lint]
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - run: |
          npm ci
          npm test
      - name: Upload
        continue-on-error: true
        uses: actions/upload-artifact@v4
`,
    );
    expect(w.error).toBeUndefined();
    expect(w.events).toEqual(['pull_request', 'push']);
    expect(w.cancelInProgress).toBe(true);
    const j = w.jobs[0]!;
    expect(j).toMatchObject({ id: 'test', hasMatrix: true, needs: ['lint'], timeoutMinutes: 10 });
    expect(j.steps.map((s) => s.label)).toEqual(['Run actions/checkout@v4', 'Run npm ci', 'Upload']);
    expect(j.steps[2]!.continueOnError).toBe(true);
    expect(j.matches.test('Node 20')).toBe(true);
    expect(j.matches.test('Lint')).toBe(false);
  });

  it('never throws on a broken or hostile file', () => {
    expect(parseWorkflow('x.yml', 'jobs: [').error).toMatch(/not valid YAML/);
    expect(parseWorkflow('x.yml', 'name: no jobs').error).toBe('no jobs');
    const bomb = `a: &a ["x","x","x","x","x","x","x","x","x"]\n${Array.from({ length: 60 }, (_, i) => `b${i}: [*a,*a,*a,*a,*a,*a,*a,*a,*a]`).join('\n')}\njobs: {}`;
    expect(parseWorkflow('x.yml', bomb).error).toMatch(/not valid YAML/);
  });

  it('matches matrix job names GitHub generates', () => {
    expect(jobNamePattern('test', undefined, true).test('test (20, ubuntu-latest)')).toBe(true);
    expect(jobNamePattern('test', undefined, false).test('test (20)')).toBe(false);
    expect(jobNamePattern('t', 'Unit tests', true).test('Unit tests (20)')).toBe(true);
    expect(jobNamePattern('t', '${{ matrix.name }}', true).test('anything')).toBe(false);
    expect(jobNamePattern('t', 'a.b (x)', false).test('aXb (x)')).toBe(false);
  });

  it('loads .github/workflows from a checkout, skipping other files', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'cipulse-wf-'));
    dirs.push(root);
    mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true });
    writeFileSync(
      path.join(root, '.github', 'workflows', 'ci.yml'),
      'on: push\njobs: { a: { runs-on: x, steps: [] } }\n',
    );
    writeFileSync(path.join(root, '.github', 'workflows', 'README.md'), '# not a workflow');
    const got = loadLocal(root)!;
    expect(got.files.map((f) => f.path)).toEqual(['.github/workflows/ci.yml']);
    expect(loadLocal(root, 'other.yml')!.files).toEqual([]);
    expect(loadLocal(path.join(root, 'missing'))).toBeNull();
  });
});

describe('workflow/cancel-in-progress', () => {
  it('warns on a pull request workflow without cancel-in-progress', () => {
    const r = audit(wf('on: [pull_request]\njobs: { t: { steps: [] } }'));
    expect(of(r, 'workflow/cancel-in-progress')[0]?.status).toBe('WARN');
  });
  it('passes with an expression, and stays silent for push-only workflows', () => {
    const ok = audit(
      wf(
        'on: pull_request\nconcurrency: { group: x, cancel-in-progress: "${{ github.event_name == \'pull_request\' }}" }\njobs: { t: { steps: [] } }',
      ),
    );
    expect(of(ok, 'workflow/cancel-in-progress')[0]?.status).toBe('PASS');
    expect(of(audit(wf('on: push\njobs: { t: { steps: [] } }')), 'workflow/cancel-in-progress')).toEqual([]);
  });
  it('stays silent when the workflows could not be read', () => {
    expect(audit(null).findings.filter((f) => f.id.startsWith('workflow/') || f.id.startsWith('honesty/'))).toEqual([]);
  });
});

describe('workflow/dependency-cache', () => {
  const job = (steps: string) => `on: push\njobs:\n  test:\n    steps:\n${steps}`;
  it('warns when npm ci runs without a cache', () => {
    const r = audit(wf(job('      - uses: actions/setup-node@v4\n      - run: npm ci\n')));
    const f = of(r, 'workflow/dependency-cache')[0];
    expect(f?.status).toBe('WARN');
    expect(f?.message).toBe('.github/workflows/ci.yml: 1 job installs node dependencies with no cache.');
  });
  it.each([
    ['setup-node cache', '      - uses: actions/setup-node@v4\n        with: { cache: npm }\n      - run: npm ci\n'],
    ['actions/cache', '      - uses: actions/cache@v4\n        with: { path: ~/.npm, key: x }\n      - run: npm ci\n'],
    [
      'setup-python cache',
      '      - uses: actions/setup-python@v5\n        with: { cache: pip }\n      - run: pip install -r r.txt\n',
    ],
    ['composer action', '      - uses: ramsey/composer-install@v3\n      - run: composer install\n'],
  ])('passes with %s', (_n, steps) => {
    expect(of(audit(wf(job(steps))), 'workflow/dependency-cache')[0]?.status).toBe('PASS');
  });
  it('flags only the ecosystem that is not cached', () => {
    const r = audit(
      wf(
        job(
          '      - uses: actions/setup-node@v4\n        with: { cache: npm }\n      - run: npm ci\n      - run: pip install x\n',
        ),
      ),
    );
    expect(of(r, 'workflow/dependency-cache')[0]?.message).toBe(
      '.github/workflows/ci.yml: 1 job installs python dependencies with no cache.',
    );
  });
  // Seen on cipulse's own release workflow: upgrading npm itself is not a dependency install.
  it('ignores global tool installs', () => {
    expect(
      of(
        audit(wf(job('      - run: npm install -g npm@12\n      - run: yarn global add x\n'))),
        'workflow/dependency-cache',
      ),
    ).toEqual([]);
  });
  it('is silent when nothing is installed', () => {
    expect(of(audit(wf(job('      - run: make test\n'))), 'workflow/dependency-cache')).toEqual([]);
  });
});

describe('workflow/full-clone', () => {
  const ci = (extra: string) =>
    `on: push\njobs:\n  t:\n    steps:\n      - uses: actions/checkout@v4\n        with: { fetch-depth: 0 }\n${extra}`;
  it('warns when nothing reads the history', () => {
    expect(of(audit(wf(ci('      - run: npm test\n'))), 'workflow/full-clone')[0]?.status).toBe('WARN');
  });
  it.each([
    'git describe --tags',
    'npx changeset version',
    'npx semantic-release',
    'git log --oneline origin/main..HEAD',
    'nx affected -t test',
  ])('is silent when a step runs %s', (cmd) => {
    expect(of(audit(wf(ci(`      - run: ${cmd}\n`))), 'workflow/full-clone')).toEqual([]);
  });
  it('is silent for a gitleaks scan by action', () => {
    expect(of(audit(wf(ci('      - uses: gitleaks/gitleaks-action@v2\n'))), 'workflow/full-clone')).toEqual([]);
  });
});

describe('tests/forced-serial', () => {
  it.each([
    'npx jest --runInBand',
    'npx vitest run --no-file-parallelism',
    'npx playwright test --workers=1',
    'node --test --test-concurrency=1',
  ])('warns on %s', (cmd) => {
    const r = audit(wf(`on: push\njobs:\n  t:\n    steps:\n      - run: ${cmd}\n`));
    expect(of(r, 'tests/forced-serial')[0]?.status).toBe('WARN');
  });
  it('reports how long the serial step takes when runs match', () => {
    const r = audit(wf('on: push\njobs:\n  test:\n    steps:\n      - run: npx jest --runInBand\n'), [
      { jobs: [{ name: 'test', steps: [['Run npx jest --runInBand', 90]] }] },
      { jobs: [{ name: 'test', steps: [['Run npx jest --runInBand', 110]] }] },
    ]);
    expect(of(r, 'tests/forced-serial')[0]?.message).toContain('takes 1m 40s at p50');
  });
  it('is silent for parallel test runs', () => {
    expect(
      of(audit(wf('on: push\njobs:\n  t:\n    steps:\n      - run: npx jest --maxWorkers=4\n')), 'tests/forced-serial'),
    ).toEqual([]);
  });
});

describe('honesty/continue-on-error', () => {
  it('fails on a test step that may fail silently', () => {
    const r = audit(wf('on: push\njobs:\n  t:\n    steps:\n      - run: npm test\n        continue-on-error: true\n'));
    expect(of(r, 'honesty/continue-on-error')[0]?.status).toBe('FAIL');
  });
  it('fails on a check job that may fail silently', () => {
    const r = audit(
      wf('on: push\njobs:\n  lint:\n    continue-on-error: true\n    steps:\n      - run: npm run lint\n'),
    );
    expect(of(r, 'honesty/continue-on-error')[0]?.status).toBe('FAIL');
  });
  it('warns on an expression or a non-check step', () => {
    const r = audit(
      wf(
        'on: push\njobs:\n  t:\n    continue-on-error: ${{ matrix.experimental }}\n    steps:\n      - name: Notify\n        run: ./notify.sh\n        continue-on-error: true\n',
      ),
    );
    expect(of(r, 'honesty/continue-on-error').map((f) => f.status)).toEqual(['WARN', 'WARN']);
  });
  it('passes when nothing may fail silently', () => {
    expect(
      of(audit(wf('on: push\njobs:\n  t:\n    steps:\n      - run: npm test\n')), 'honesty/continue-on-error')[0]
        ?.status,
    ).toBe('PASS');
  });
});

describe('honesty/retry', () => {
  const step = (s: string) => wf(`on: push\njobs:\n  t:\n    steps:\n${s}`);
  it.each([
    ['a retry action', '      - uses: nick-fields/retry@v3\n        with: { command: npm test, max_attempts: 3 }\n'],
    ['playwright retries', '      - run: npx playwright test --retries=2\n'],
    ['jest retries', '      - run: npx jest --retries 3\n'],
    ['pytest reruns', '      - run: pytest --reruns 2\n'],
  ])('fails on %s', (_n, s) => {
    expect(of(audit(step(s)), 'honesty/retry')[0]?.status).toBe('FAIL');
  });
  it('warns on a test loop', () => {
    const s = '      - run: |\n          for i in 1 2 3; do npm test && break; done\n';
    expect(of(audit(step(s)), 'honesty/retry')[0]?.status).toBe('WARN');
  });
  it.each([
    ['curl --retry', '      - run: curl --retry 5 -fsSL https://example.com/x.sh -o x.sh\n'],
    ['retries set to zero', '      - run: npx playwright test --retries=0\n'],
    ['a loop over packages', '      - run: |\n          for p in packages/*; do echo $p; done\n'],
  ])('passes %s', (_n, s) => {
    expect(of(audit(step(s)), 'honesty/retry')[0]?.status).toBe('PASS');
  });
});

describe('honesty/timeout-padding', () => {
  const yaml = (min: number) =>
    `on: push\njobs:\n  test:\n    timeout-minutes: ${min}\n    steps:\n      - run: npm test\n`;
  const runs: RunSpec[] = Array.from({ length: 5 }, () => ({
    jobs: [{ name: 'test', steps: [['Run npm test', 60]] }],
  }));
  it('warns when the timeout is far above any real run', () => {
    const f = of(audit(wf(yaml(120)), runs), 'honesty/timeout-padding')[0];
    expect(f?.status).toBe('WARN');
    expect(f?.fix).toContain('5 minutes');
  });
  it('accepts a sane hang guard', () => {
    expect(of(audit(wf(yaml(30)), runs), 'honesty/timeout-padding')).toEqual([]);
  });
});

describe('work rules', () => {
  const install = (s: number): [string, number] => ['Run npm ci', s];
  it('work/repeated-install warns when slow installs repeat across jobs', () => {
    const specs: RunSpec[] = Array.from({ length: 4 }, () => ({
      jobs: ['lint', 'test', 'build'].map((name) => ({
        name,
        steps: [install(40), ['Run npm run x', 10]] as [string, number][],
      })),
    }));
    const f = of(audit(null, specs), 'work/repeated-install')[0];
    expect(f?.status).toBe('WARN');
    expect(f?.message).toContain('in 3 jobs, 40s each');
  });
  it('work/repeated-install is silent when installs are cached and cheap', () => {
    const specs: RunSpec[] = Array.from({ length: 4 }, () => ({
      jobs: ['lint', 'test'].map((name) => ({
        name,
        steps: [install(6), ['Run npm run x', 10]] as [string, number][],
      })),
    }));
    expect(of(audit(null, specs), 'work/repeated-install')).toEqual([]);
  });
  it('work/long-pole names the slow job others wait for', () => {
    const specs: RunSpec[] = Array.from({ length: 3 }, () => ({
      jobs: [
        { name: 'build', steps: [['Run npm run build', 80]] },
        { name: 'e2e', created: 80, steps: [['Run e2e', 20]] },
        { name: 'deploy-preview', created: 81, steps: [['Run deploy', 5]] },
      ],
    }));
    const f = of(audit(null, specs), 'work/long-pole')[0];
    expect(f?.message).toBe('2 jobs wait for build to finish before starting, and build takes 1m 20s at p50.');
  });
  it('work/long-pole is silent when the job everyone waits for is fast', () => {
    const specs: RunSpec[] = Array.from({ length: 3 }, () => ({
      jobs: [
        { name: 'build', steps: [['Run build', 10]] },
        { name: 'e2e', created: 10, steps: [['Run e2e', 20]] },
      ],
    }));
    expect(of(audit(null, specs), 'work/long-pole')).toEqual([]);
  });
});
