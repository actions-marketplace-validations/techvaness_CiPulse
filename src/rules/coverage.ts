import { terms } from '../terms.js';
import { jobRan } from '../tables.js';
import { plural } from '../text.js';
import type { Rule } from './types.js';

/** Runs whose jobs never ran a step: their timings would read as fast passes, so they are left out and named. */
export const coverageRules: Rule[] = [
  {
    id: 'runs/never-ran',
    title: 'Every run in the window ran its jobs',
    run(ctx) {
      const notRun = ctx.allRuns.filter((r) => !r.jobs.some(jobRan));
      const partial = ctx.allRuns.filter((r) => r.jobs.some(jobRan) && r.jobs.some((j) => !jobRan(j)));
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
          fix: terms(ctx.provider).neverRanFix,
        },
      ];
    },
  },
  {
    id: 'runs/no-logs',
    title: 'Every job could be split into setup and running',
    run(ctx) {
      const jobs = ctx.runs.flatMap((r) => r.jobs);
      const blind = jobs.filter((j) => j.stepsKnown === false);
      if (!blind.length) return [];
      return [
        {
          id: 'runs/no-logs',
          status: 'INFO',
          message: `${blind.length} of ${plural(jobs.length, 'job')} were measured without their logs, so their setup and running time are not split out.`,
          evidence: [
            'Waiting, total and wall times still count. Setup, running and teardown come only from the jobs whose log was read.',
          ],
          fix: 'Set GITLAB_TOKEN to a token with the read_api scope (GitLab only serves job logs to signed-in users), or raise --logs.',
        },
      ];
    },
  },
];
