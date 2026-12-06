import { groupBy } from '../stats.js';
import type { Flakiness, Run } from '../types.js';
import type { Rule } from './types.js';

const FAILED = new Set(['failure', 'timed_out']);
export const WORLD_EVENTS = new Set(['schedule', 'dynamic']);

/** `1, 2, 3 and 9 more`. */
function ids(list: number[]): string {
  return list.length <= 3 ? list.join(', ') : `${list.slice(0, 3).join(', ')} and ${list.length - 3} more`;
}

/**
 * Reruns that ended green, and commits that failed in one run and passed in a later run of the same workflow.
 * Under the "never hide failures" rule each one is a bug to find, never noise to rerun past.
 */
export function flakiness(runs: readonly Run[]): Flakiness {
  const reruns = runs
    .filter((r) => r.attempt > 1)
    .map((r) => ({ runId: r.id, attempt: r.attempt, conclusion: r.conclusion, event: r.event, headSha: r.headSha }));
  const rerunsGreen = runs
    .filter((r) => r.attempt > 1 && r.conclusion === 'success' && r.previousAttemptConclusion !== 'success')
    .map((r) => r.id);

  const sameShaFlips: Flakiness['sameShaFlips'] = [];
  // Scheduled and dynamic runs (Dependabot, Pages, CodeQL) check the outside world on an unchanged commit, so
  // their results change with it: a flip there is not a flaky check of the code.
  const codeRuns = runs.filter((r) => !WORLD_EVENTS.has(r.event));
  for (const group of groupBy(codeRuns, (r) => `${r.workflowId}:${r.headSha}`).values()) {
    const sorted = [...group].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const firstFail = sorted.findIndex((r) => FAILED.has(r.conclusion ?? ''));
    if (firstFail < 0) continue;
    const passedAfter = sorted.slice(firstFail + 1).filter((r) => r.conclusion === 'success');
    if (!passedAfter.length) continue;
    sameShaFlips.push({
      headSha: sorted[0]!.headSha,
      failed: sorted.filter((r) => FAILED.has(r.conclusion ?? '')).map((r) => r.id),
      passed: passedAfter.map((r) => r.id),
    });
  }
  return { reruns, rerunsGreen, sameShaFlips };
}

const FIX =
  'Treat it as a bug: read the log of the failed attempt, reproduce it, and fix the cause (shared state, ordering, time, network). Never add retries or continue-on-error.';

export const flakinessRules: Rule[] = [
  {
    id: 'flaky/rerun-green',
    title: 'No reruns that turned green',
    run(ctx) {
      const f = flakiness(ctx.allRuns);
      if (!f.rerunsGreen.length) {
        return [
          {
            id: 'flaky/rerun-green',
            status: 'PASS',
            message: `No run needed a rerun to pass (${f.reruns.length} reruns in the window).`,
            evidence: [],
          },
        ];
      }
      return [
        {
          id: 'flaky/rerun-green',
          status: 'WARN',
          message: `${f.rerunsGreen.length} runs failed, were rerun, and passed: a check that needs a second go has a bug.`,
          evidence: f.rerunsGreen.slice(0, 10).map((id) => `run ${id}`),
          fix: FIX,
        },
      ];
    },
  },
  {
    id: 'flaky/same-sha-flip',
    title: 'No commit both failed and passed',
    run(ctx) {
      const f = flakiness(ctx.allRuns);
      if (!f.sameShaFlips.length) {
        return [
          {
            id: 'flaky/same-sha-flip',
            status: 'PASS',
            message: 'No commit failed and then passed on the same workflow.',
            evidence: [],
          },
        ];
      }
      return [
        {
          id: 'flaky/same-sha-flip',
          status: 'WARN',
          message: `${f.sameShaFlips.length} commits failed in one run and passed in a later run of the same workflow.`,
          evidence: f.sameShaFlips
            .slice(0, 10)
            .map((x) => `${x.headSha.slice(0, 7)}: failed in ${ids(x.failed)}, passed in ${ids(x.passed)}`),
          fix: `${FIX} If the failure came from outside the code (a pull request base that moved, an outage), say so in the run's notes.`,
        },
      ];
    },
  },
];
