import { describe, expect, it } from 'vitest';
import { runnerKind, splitJob, stepBucket } from '../src/split.js';
import { dur, estimateCost, pct } from '../src/stats.js';
import { apiJob } from './helpers.js';

describe('splitJob', () => {
  const job = apiJob({
    name: 'test',
    wait: 4,
    steps: [
      ['Set up job', 2],
      ['Run actions/checkout@v4', 3],
      ['Setup Node', 5],
      ['Run npm ci', 10],
      ['Run npm test', 30],
      ['Post Setup Node', 1],
      ['Complete job', 1],
    ],
  });

  it('splits a job into waiting, setup, running and teardown, counting `Run npm ci` as setup', () => {
    const j = splitJob(job);
    expect(j.waiting).toBe(4);
    expect(j.setup).toBe(20);
    expect(j.teardown).toBe(2);
    expect(j.total).toBe(52);
    expect(j.running).toBe(30);
    expect(j.steps.map((s) => s.bucket)).toEqual([
      'setup',
      'setup',
      'setup',
      'setup',
      'running',
      'teardown',
      'teardown',
    ]);
  });

  it('splits exactly like ci_audit.py with the ci_audit classifier', () => {
    const j = splitJob(job, 'ci_audit');
    expect(j.setup).toBe(10);
    expect(j.running).toBe(40);
  });

  it('classifies steps exactly like ci_audit.py', () => {
    const b = (n: string) => stepBucket(n, 'ci_audit');
    expect(b('Set up job')).toBe('setup');
    expect(b('Initialize containers')).toBe('setup');
    expect(b('Install dependencies')).toBe('setup');
    expect(b('Run pnpm install')).toBe('running'); // ^install only matches at the start
    expect(b('Restore cache')).toBe('setup');
    expect(b('Run dtolnay/rust-toolchain@stable')).toBe('setup');
    expect(b('Post Run actions/checkout@v4')).toBe('teardown');
    expect(b('Stop containers')).toBe('teardown');
    expect(b('Run npm test')).toBe('running');
  });

  it.each([
    ['Run npm ci', 'setup'],
    ['Run npm install --no-audit', 'setup'],
    ['Run npm i', 'setup'],
    ['Run pnpm install --frozen-lockfile', 'setup'],
    ['Run yarn --frozen-lockfile', 'setup'],
    ['Run yarn', 'setup'],
    ['Run bun install', 'setup'],
    ['Run pip install -r requirements.txt', 'setup'],
    ['Run python -m pip install .', 'setup'],
    ['Run composer install --no-interaction', 'setup'],
    ['Run sudo apt-get update', 'setup'],
    ['Run npx playwright install --with-deps', 'setup'],
    ['Run npm init -y', 'running'],
    ['Run npm info x', 'running'],
    ['Run npm test', 'running'],
    ['Run yarn test', 'running'],
    ['Run pnpm i18n:check', 'running'],
    ['Run composer test', 'running'],
  ])('cipulse classifier: %s is %s', (name, bucket) => {
    expect(stepBucket(name)).toBe(bucket);
  });

  it('handles a job with no steps and missing timestamps', () => {
    const j = splitJob({
      id: 1,
      name: 'x',
      conclusion: 'failure',
      created_at: '2026-12-01T10:00:00Z',
      started_at: '2026-12-01T10:00:03Z',
      completed_at: null,
      steps: null,
    });
    expect(j.waiting).toBe(3);
    expect(j.total).toBeNull();
    expect(j.running).toBeNull();
    expect(j.steps).toEqual([]);
  });

  it('never lets running go negative', () => {
    const j = splitJob({
      id: 1,
      name: 'x',
      conclusion: 'success',
      created_at: '2026-12-01T10:00:00Z',
      started_at: '2026-12-01T10:00:00Z',
      completed_at: '2026-12-01T10:00:05Z',
      steps: [
        {
          name: 'Set up job',
          number: 1,
          conclusion: 'success',
          started_at: '2026-12-01T10:00:00Z',
          completed_at: '2026-12-01T10:00:09Z',
        },
      ],
    });
    expect(j.running).toBe(0);
  });
});

describe('runnerKind', () => {
  it.each([
    [['ubuntu-latest'], 'linux'],
    [['ubuntu-24.04'], 'linux'],
    [['ubuntu-24.04-arm'], 'linux-arm'],
    [['windows-latest'], 'windows'],
    [['windows-2025'], 'windows'],
    [['windows-11-arm'], 'windows'],
    [['macos-15'], 'macos'],
    [['macos-latest'], 'macos'],
    [['macos-15-xlarge'], 'other'],
    [['ubuntu-latest-16-cores'], 'other'],
    [['self-hosted', 'linux', 'x64'], 'self-hosted'],
    [[], 'other'],
  ])('%j is %s', (labels, kind) => {
    expect(runnerKind(labels)).toBe(kind);
  });
});

describe('pct', () => {
  it('interpolates between closest ranks like ci_audit.py', () => {
    expect(pct([1, 2, 3, 4], 50)).toBe(2.5);
    expect(pct([10, 20, 30, 40, 50], 95)).toBeCloseTo(48);
    expect(pct([7], 95)).toBe(7);
  });
  it('ignores nulls and returns null for no data', () => {
    expect(pct([null, 4, null, 2], 50)).toBe(3);
    expect(pct([null], 50)).toBeNull();
    expect(pct([], 95)).toBeNull();
  });
});

describe('dur', () => {
  it('formats seconds', () => {
    expect(dur(null)).toBe('-');
    expect(dur(4.4)).toBe('4s');
    expect(dur(125)).toBe('2m 05s');
    expect(dur(3720)).toBe('1h 02m');
  });
});

describe('estimateCost', () => {
  const jobs = [
    { runner: 'linux' as const, total: 61 }, // 2 minutes
    { runner: 'linux' as const, total: 5 }, // 1 minute
    { runner: 'windows' as const, total: 120 }, // 2 minutes
    { runner: 'macos' as const, total: 30 }, // 1 minute
    { runner: 'other' as const, total: 200 }, // 4 minutes, unpriced
    { runner: 'self-hosted' as const, total: 600 }, // 10 minutes, not billed
    { runner: 'linux' as const, total: null }, // never finished: not counted
  ];

  it('rounds each job up to a whole minute and applies the per-runner rate', () => {
    const c = estimateCost(jobs, false);
    const by = Object.fromEntries(c.lines.map((l) => [l.runner, l]));
    expect(by.linux).toMatchObject({ jobs: 2, minutes: 3, usd: 0.02 });
    expect(by.windows).toMatchObject({ minutes: 2, usd: 0.02 });
    expect(by.macos).toMatchObject({ minutes: 1, usd: 0.06 });
    expect(by.other).toMatchObject({ minutes: 4, rate: null, usd: null });
    expect(by['self-hosted']).toMatchObject({ minutes: 10, usd: 0 });
    expect(c.minutes).toBe(20);
    expect(c.usd).toBe(0.1);
    expect(c.note).toMatch(/not priced/);
  });

  it('is free for standard runners on a public repository', () => {
    const c = estimateCost(jobs, true);
    expect(c.lines.find((l) => l.runner === 'macos')!.usd).toBe(0);
    expect(c.lines.find((l) => l.runner === 'other')!.usd).toBeNull();
    expect(c.usd).toBe(0);
    expect(c.note).toMatch(/free on public/);
  });
});

describe('wrap', () => {
  it('wraps prose at the width and keeps long words whole', async () => {
    const { wrap } = await import('../src/reporters/pretty.js');
    expect(wrap('aaa bbb ccc ddd', 7)).toEqual(['aaa bbb', 'ccc ddd']);
    expect(wrap('x averyveryverylongword y', 5)).toEqual(['x', 'averyveryverylongword', 'y']);
    expect(wrap('', 10)).toEqual([]);
  });
});
