import { plural } from '../text.js';
import type { Rule } from './types.js';

/** Runs whose jobs never ran a step: their timings would read as fast passes, so they are left out and named. */
export const coverageRules: Rule[] = [
  {
    id: 'runs/never-ran',
    title: 'Every run in the window ran its jobs',
    run(ctx) {
      const notRun = ctx.allRuns.filter((r) => !r.jobs.some((j) => j.steps.length > 0));
      const partial = ctx.allRuns.filter(
        (r) => r.jobs.some((j) => j.steps.length > 0) && r.jobs.some((j) => j.steps.length === 0),
      );
      if (!notRun.length && !partial.length) return [];
      const evidence = notRun
        .slice(0, 5)
        .map((r) => `run ${r.id} (${r.event}, ${r.createdAt.slice(0, 10)}): ${r.conclusion ?? 'no conclusion'}`);
      if (partial.length) evidence.push(`${plural(partial.length, 'other run')} had some jobs that never started`);
      return [
        {
          id: 'runs/never-ran',
          status: notRun.length === ctx.allRuns.length ? 'FAIL' : 'WARN',
          message: `${notRun.length} of ${plural(ctx.allRuns.length, 'run')} ended before any job ran a step, so their timings are left out.`,
          evidence,
          fix: 'Open one of these runs on GitHub: a billing or spending limit, a runner label nobody serves, or an invalid workflow file stops jobs before they start.',
        },
      ];
    },
  },
];
