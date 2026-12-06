import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { jobRows, triggerRows } from '../src/audit.js';
import { toRun } from '../src/collect.js';
import { loadFixture, type Fixture } from './helpers.js';

interface PyOut {
  trigger: Record<string, [number, number | null, number | null]>;
  jobs: Record<
    string,
    Record<'waiting' | 'setup' | 'running' | 'total', [number | null, number | null]> & { n: number }
  >;
}

/**
 * ci_audit.py's numbers on the same data (made by running its own functions over the fixture). The port must
 * agree to within a second. Jobs that never ran are kept here because the Python script keeps them.
 */
function checkParity(fx: Fixture, py: PyOut): void {
  const runs = fx.runs.map((r) => toRun(r, fx.jobs[`${r.id}/${r.run_attempt}`] ?? [], 'ci_audit'));
  const close = (a: number | null, b: number | null) => {
    if (a === null || b === null) expect(a).toBe(b);
    else expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
  };
  const trig = triggerRows(runs);
  expect(trig.map((t) => t.event)).toEqual(Object.keys(py.trigger));
  for (const t of trig) {
    const [n, p50, p95] = py.trigger[t.event]!;
    expect(t.n).toBe(n);
    close(t.p50, p50);
    close(t.p95, p95);
  }
  const jobs = jobRows(runs);
  expect(jobs.map((j) => j.name)).toEqual(Object.keys(py.jobs));
  for (const j of jobs) {
    const want = py.jobs[j.name]!;
    expect(j.n).toBe(want.n);
    for (const k of ['waiting', 'setup', 'running', 'total'] as const) {
      close(j[k].p50, want[k][0]);
      close(j[k].p95, want[k][1]);
    }
  }
}

describe('parity with ci_audit.py', () => {
  for (const name of ['small', 'never-ran']) {
    it(`agrees within 1 s on the ${name} fixture`, () => {
      const py = JSON.parse(readFileSync(new URL(`./fixtures/${name}.python.json`, import.meta.url), 'utf8')) as PyOut;
      checkParity(loadFixture(name), py);
    });
  }

  // A larger, private recording checked locally: CIPULSE_PARITY=path/to/fixture.json, with fixture.python.json beside it.
  const extra = process.env.CIPULSE_PARITY;
  it.runIf(extra && existsSync(extra))('agrees within 1 s on the local fixture in CIPULSE_PARITY', () => {
    const fx = JSON.parse(readFileSync(extra!, 'utf8')) as Fixture;
    const py = JSON.parse(readFileSync(extra!.replace(/\.json$/, '.python.json'), 'utf8')) as PyOut;
    checkParity(fx, py);
  });
});
