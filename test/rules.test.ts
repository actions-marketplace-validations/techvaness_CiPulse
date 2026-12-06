import { describe, expect, it } from 'vitest';
import { buildReport, exitCode } from '../src/audit.js';
import { toRun } from '../src/collect.js';
import type { Finding, Report } from '../src/types.js';
import { loadFixture, makeFixture, type Fixture, type JobSpec } from './helpers.js';

function report(fx: Fixture): Report {
  const runs = fx.runs.map((r) => {
    const run = toRun(r, fx.jobs[`${r.id}/${r.run_attempt}`] ?? []);
    if (r.run_attempt > 1)
      run.previousAttemptConclusion = fx.attempts[`${r.id}/${r.run_attempt - 1}`]?.conclusion ?? null;
    return run;
  });
  return buildReport({ repo: 'o/r', workflow: 'ci.yml', runs, publicRepo: !fx.repo.private });
}

const find = (r: Report, id: string): Finding | undefined => r.findings.find((f) => f.id === id);

/** A job: `wait` s queued, `setup` s of install, `run` s of tests. */
const job = (name: string, wait: number, setup: number, run: number, extra: Partial<JobSpec> = {}): JobSpec => ({
  name,
  wait,
  steps: [
    ['Set up job', 1],
    ['Install dependencies', Math.max(setup - 1, 0)],
    ['Run npm test', run],
  ],
  ...extra,
});

const fast = makeFixture(Array.from({ length: 6 }, () => ({ jobs: [job('lint', 2, 8, 10), job('test', 2, 10, 20)] })));

describe('budget rules', () => {
  it('pass when every budget is met', () => {
    const r = report(fast);
    for (const id of ['budget/pr-p50', 'budget/pr-p95', 'budget/waiting', 'budget/setup', 'budget/slowest-job']) {
      expect(find(r, id)?.status, id).toBe('PASS');
    }
    expect(exitCode(r, 'fail')).toBe(0);
    expect(exitCode(r, 'warn')).toBe(0);
  });

  it('warn just over budget and fail when clearly over (50%)', () => {
    const slow = makeFixture(
      Array.from({ length: 4 }, () => ({ jobs: [job('build', 6, 20, 25), job('e2e', 2, 10, 70)] })),
    );
    const r = report(slow);
    expect(find(r, 'budget/waiting')?.status).toBe('WARN'); // 6 s against 5 s
    expect(find(r, 'budget/setup')?.status).toBe('WARN'); // 20 s against 15 s
    expect(find(r, 'budget/slowest-job')?.status).toBe('FAIL'); // e2e 81 s against 35 s
    expect(find(r, 'budget/pr-p50')?.status).toBe('WARN'); // 82 s wall: over 60 s, under 90 s
    expect(find(r, 'budget/setup')?.evidence.join('\n')).toContain('build: p50 20s');
    expect(find(r, 'budget/slowest-job')?.message).toContain('e2e');
    expect(find(r, 'budget/setup')?.fix).toMatch(/cache/i);
    expect(exitCode(r, 'fail')).toBe(1);
    expect(exitCode(r, 'never')).toBe(0);
  });

  it('measures pull request runs, and says so when it falls back to every run', () => {
    const mixed = makeFixture([
      ...Array.from({ length: 3 }, () => ({ event: 'pull_request', jobs: [job('t', 1, 5, 10)] })),
      ...Array.from({ length: 3 }, () => ({ event: 'push', jobs: [job('t', 1, 5, 300)] })),
    ]);
    expect(find(report(mixed), 'budget/pr-p50')?.status).toBe('PASS');
    expect(find(report(mixed), 'budget/pr-p50')?.evidence[0]).toMatch(/3 pull request runs/);

    const pushOnly = makeFixture(Array.from({ length: 3 }, () => ({ event: 'push', jobs: [job('t', 1, 5, 10)] })));
    expect(find(report(pushOnly), 'budget/pr-p50')?.evidence[0]).toMatch(/No pull request runs/);
  });
});

describe('runs/never-ran', () => {
  it('fails when no run in the window ran a step, and reports no timings as passing', () => {
    const r = report(loadFixture('never-ran'));
    expect(find(r, 'runs/never-ran')?.status).toBe('FAIL');
    expect(r.window).toMatchObject({ runs: 24, measured: 0 });
    expect(r.findings.filter((f) => f.id.startsWith('budget/'))).toEqual([]);
    expect(r.jobs).toEqual([]);
    expect(exitCode(r, 'fail')).toBe(1);
  });

  it('warns and leaves the dead runs out of the timings when only some never ran', () => {
    const fx = makeFixture([
      { jobs: [job('t', 1, 5, 10)] },
      { conclusion: 'failure', jobs: [{ name: 't', steps: [] }] },
      { jobs: [job('t', 1, 5, 10)] },
    ]);
    const r = report(fx);
    expect(find(r, 'runs/never-ran')?.status).toBe('WARN');
    expect(r.window).toMatchObject({ runs: 3, measured: 2 });
    expect(r.jobs[0]!.n).toBe(2);
    expect(r.outcomes.failure).toBe(1);
  });

  it('stays silent when every run ran', () => {
    expect(find(report(fast), 'runs/never-ran')).toBeUndefined();
  });
});

describe('flakiness rules', () => {
  it('flags a rerun that turned green as a bug, not noise', () => {
    const fx = makeFixture([{ id: 5, attempt: 2, jobs: [job('t', 1, 5, 10)] }, { jobs: [job('t', 1, 5, 10)] }]);
    const r = report(fx);
    const f = find(r, 'flaky/rerun-green');
    expect(f?.status).toBe('WARN');
    expect(f?.evidence).toEqual(['run 5']);
    expect(f?.fix).toMatch(/Never add retries/);
    expect(r.flakiness.reruns).toHaveLength(1);
  });

  it('does not count a rerun of a run that had already passed', () => {
    const fx = makeFixture([{ id: 5, attempt: 2, jobs: [job('t', 1, 5, 10)] }], { previous: { 5: 'success' } });
    expect(find(report(fx), 'flaky/rerun-green')?.status).toBe('PASS');
  });

  it('flags a commit that failed and then passed on the same workflow', () => {
    const fx = makeFixture([
      { id: 1, sha: 'a'.repeat(40), conclusion: 'failure', at: 0, jobs: [job('t', 1, 5, 10)] },
      { id: 2, sha: 'a'.repeat(40), conclusion: 'success', at: 600, jobs: [job('t', 1, 5, 10)] },
      { id: 3, sha: 'b'.repeat(40), conclusion: 'success', at: 1200, jobs: [job('t', 1, 5, 10)] },
      { id: 4, sha: 'b'.repeat(40), conclusion: 'failure', at: 1800, jobs: [job('t', 1, 5, 10)] },
      { id: 5, sha: 'c'.repeat(40), workflowId: 1, conclusion: 'failure', at: 0, jobs: [job('t', 1, 5, 10)] },
      { id: 6, sha: 'c'.repeat(40), workflowId: 2, conclusion: 'success', at: 600, jobs: [job('t', 1, 5, 10)] },
    ]);
    const f = find(report(fx), 'flaky/same-sha-flip');
    expect(f?.status).toBe('WARN');
    expect(f?.message).toMatch(/^1 commits/);
    expect(f?.evidence).toEqual(['aaaaaaa: failed in 1, passed in 2']);
  });

  // Seen on a real repository: Dependabot update runs (event `dynamic`) fail and pass on an unchanged main commit
  // as the registries change. That is not a flaky check of the code.
  it.each(['schedule', 'dynamic'])('ignores %s runs, which check the outside world', (event) => {
    const fx = makeFixture([
      { id: 1, event, sha: 'd'.repeat(40), conclusion: 'failure', at: 0, jobs: [job('t', 1, 5, 10)] },
      { id: 2, event, sha: 'd'.repeat(40), conclusion: 'success', at: 600, jobs: [job('t', 1, 5, 10)] },
    ]);
    expect(find(report(fx), 'flaky/same-sha-flip')?.status).toBe('PASS');
  });

  it('keeps long run lists short', () => {
    const fx = makeFixture([
      ...[1, 2, 3, 4, 5].map((id) => ({
        id,
        sha: 'e'.repeat(40),
        conclusion: 'failure',
        at: id * 60,
        jobs: [job('t', 1, 5, 10)],
      })),
      { id: 6, sha: 'e'.repeat(40), conclusion: 'success', at: 600, jobs: [job('t', 1, 5, 10)] },
    ]);
    expect(find(report(fx), 'flaky/same-sha-flip')?.evidence).toEqual([
      'eeeeeee: failed in 1, 2, 3 and 2 more, passed in 6',
    ]);
  });
});

describe('report tables', () => {
  it('breaks the slowest job down by step, in step order', () => {
    const r = report(fast);
    expect(r.slowestJob?.name).toBe('test');
    expect(r.slowestJob?.steps.map((s) => [s.name, s.bucket])).toEqual([
      ['Set up job', 'setup'],
      ['Install dependencies', 'setup'],
      ['Run npm test', 'running'],
    ]);
  });

  it('counts where the time goes and prices a private repository', () => {
    const r = report(fast);
    expect(r.buckets.find((b) => b.bucket === 'waiting')!.seconds).toBe(24);
    expect(r.cost.publicRepo).toBe(false);
    expect(r.cost.minutes).toBe(12);
    expect(r.cost.usd).toBe(0.07);
  });
});
