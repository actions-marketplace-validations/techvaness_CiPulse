import { jobRows } from '../tables.js';
import { dur } from '../stats.js';
import { printable } from '../text.js';
import type { Finding, JobRow, Status } from '../types.js';
import type { WfJob, WfStep, Workflow } from '../workflows.js';
import { infraOnly } from '../gitlab/ci.js';
import type { AuditContext, Rule } from './types.js';

const PR_EVENTS = ['pull_request', 'pull_request_target', 'merge_request_event'];

const gitlab = (ctx: AuditContext): boolean => ctx.provider === 'gitlab';

/** Workflows the report is about: the one named with --workflow, or all of them. Broken files are skipped. */
function workflows(ctx: AuditContext): Workflow[] {
  return (ctx.workflows?.files ?? []).filter((w) => !w.error);
}

function where(w: Workflow, j?: WfJob, s?: WfStep): string {
  const parts = [w.path];
  if (j) parts.push(`job ${printable(j.id)}`);
  if (s) parts.push(`step ${s.index + 1}${s.label ? ` (${printable(s.label)})` : ''}`);
  return parts.join(', ');
}

/** Timings for one YAML job, from the runs of its own workflow (matrix variants merged by name pattern). */
export function timingsFor(ctx: AuditContext, w: Workflow, j: WfJob): JobRow[] {
  const runs = ctx.runs.filter((r) => !r.workflowPath || r.workflowPath === w.path);
  return jobRows(runs).filter((row) => j.matches.test(row.name));
}

function lines(run: string | undefined): string[] {
  return (run ?? '').split('\n').map((l) => l.trim());
}

// ---------------------------------------------------------------- concurrency

const cancelInProgress: Rule = {
  id: 'workflow/cancel-in-progress',
  title: 'Pull request workflows cancel superseded runs',
  run(ctx) {
    const out: Finding[] = [];
    for (const w of workflows(ctx)) {
      if (!w.events.some((e) => PR_EVENTS.includes(e))) continue;
      const jobsCancel =
        w.jobs.length > 0 && w.jobs.every((j) => j.cancelInProgress === true || typeof j.cancelInProgress === 'string');
      if (w.cancelInProgress === true || typeof w.cancelInProgress === 'string' || jobsCancel) {
        out.push({
          id: this.id,
          status: 'PASS',
          message: gitlab(ctx)
            ? `${w.path} lets a newer push cancel a superseded merge request pipeline.`
            : `${w.path} cancels superseded pull request runs.`,
          evidence: [],
        });
        continue;
      }
      out.push({
        id: this.id,
        status: 'WARN',
        message: gitlab(ctx)
          ? `${w.path} runs merge request pipelines, but a newer push cannot cancel the one it supersedes.`
          : `${w.path} runs on pull requests but does not cancel a run when a newer push supersedes it.`,
        evidence: [
          gitlab(ctx)
            ? 'Not every job is `interruptible: true`, so once one has started GitLab will not auto-cancel the pipeline.'
            : w.hasConcurrency
              ? 'It has a concurrency group without cancel-in-progress.'
              : 'It has no concurrency group.',
        ],
        fix: gitlab(ctx)
          ? 'Set `interruptible: true` under `default:` (and `false` only on deploy jobs), with Auto-cancel redundant pipelines on, so stale pipelines stop taking runners.'
          : "Add `concurrency: { group: ci-${{ github.ref }}, cancel-in-progress: ${{ github.event_name == 'pull_request' }} }` so stale runs stop taking runners.",
      });
    }
    return out;
  },
};

// ---------------------------------------------------------------- dependency cache

type Eco = 'node' | 'python' | 'php' | 'ruby';
const INSTALLS: [Eco, RegExp][] = [
  ['node', /^(sudo )?(npm (ci|install|i)\b|pnpm (install|i)\b|yarn( install)?( |$))/],
  ['python', /^((python3? -m )?pip3? install\b|poetry install\b)/],
  ['php', /^composer install\b/],
  ['ruby', /^bundle install\b/],
];

const GLOBAL = /\s(-g|--global)(\s|$)|^(sudo )?yarn global\b/;

/** Ecosystems whose dependencies a job installs. */
function installs(j: WfJob): Set<Eco> {
  const out = new Set<Eco>();
  for (const s of j.steps) {
    for (const line of lines(s.run)) {
      // A global tool (`npm install -g npm@11`) is not the project's dependencies: there is no lockfile to key on.
      if (GLOBAL.test(line)) continue;
      for (const [eco, re] of INSTALLS) if (re.test(line)) out.add(eco);
    }
  }
  return out;
}

/** Ecosystems a job caches. A plain actions/cache step is taken to cover all of them. */
function caches(j: WfJob): Set<Eco> | 'all' {
  if (j.cacheDeclared) return 'all';
  const out = new Set<Eco>();
  for (const s of j.steps) {
    const uses = (s.uses ?? '').toLowerCase();
    if (/^actions\/cache(\/restore)?@/.test(uses)) return 'all';
    if (uses.startsWith('actions/setup-node@') && s.with.cache) out.add('node');
    if (uses.startsWith('actions/setup-python@') && s.with.cache) out.add('python');
    if (uses.startsWith('ruby/setup-ruby@') && (s.with['bundler-cache'] === true || s.with['bundler-cache'] === 'true'))
      out.add('ruby');
    if (uses.startsWith('ramsey/composer-install@')) out.add('php');
    if (uses.startsWith('astral-sh/setup-uv@') && s.with['enable-cache']) out.add('python');
  }
  return out;
}

const dependencyCache: Rule = {
  id: 'workflow/dependency-cache',
  title: 'Jobs that install dependencies cache them',
  run(ctx) {
    const out: Finding[] = [];
    let checked = 0;
    for (const w of workflows(ctx)) {
      // One finding per workflow, one evidence line per job: the fix is the same everywhere.
      const lines: string[] = [];
      const ecos = new Set<Eco>();
      for (const j of w.jobs) {
        const need = installs(j);
        if (!need.size) continue;
        checked += 1;
        const have = caches(j);
        const missing = have === 'all' ? [] : [...need].filter((e) => !have.has(e));
        if (!missing.length) continue;
        missing.forEach((e) => ecos.add(e));
        const rows = timingsFor(ctx, w, j);
        const setup = rows.length ? `, setup ${dur(rows[0]!.setup.p50)} at p50` : '';
        lines.push(`job ${printable(j.id)}: ${missing.join(' and ')}${setup}`);
      }
      if (!lines.length) continue;
      out.push({
        id: this.id,
        status: 'WARN',
        message: `${w.path}: ${lines.length === 1 ? '1 job installs' : `${lines.length} jobs install`} ${[...ecos].join(' and ')} dependencies with no cache.`,
        evidence: lines,
        fix: gitlab(ctx)
          ? 'Add a `cache:` keyed on the lockfile (`key: { files: [package-lock.json] }`) over the package manager cache (for example `.npm/` with `npm ci --cache .npm --prefer-offline`), so installs restore instead of download.'
          : ecos.has('node')
            ? 'Add `cache: npm` (or pnpm, yarn) to actions/setup-node, keyed on the lockfile, so installs restore instead of download.'
            : 'Cache the package directory with actions/cache keyed on the lockfile (or the cache option of the setup action).',
      });
    }
    if (checked && !out.length) {
      out.push({
        id: this.id,
        status: 'PASS',
        message: `Every job that installs dependencies caches them (${checked}).`,
        evidence: [],
      });
    }
    return out;
  },
};

// ---------------------------------------------------------------- full clone

/** Commands that read git history, where `fetch-depth: 0` is needed. */
const NEEDS_HISTORY =
  /\bgit (log|describe|rev-list|merge-base|shortlog|blame)\b|\bgit diff\b.*\.\.|HEAD~|\bchangeset|semantic-release|release-please|\bnx affected\b|turbo .*--filter=.*\[|--changed\b|\blerna\b|gitleaks|trufflehog|commitlint|sonar|git-cliff|standard-version|setuptools.scm|versioneer|gitversion|nbgv/i;

const fullClone: Rule = {
  id: 'workflow/full-clone',
  title: 'Checkouts fetch only the history they need',
  run(ctx) {
    const out: Finding[] = [];
    for (const w of workflows(ctx)) {
      for (const j of w.jobs) {
        if (j.fullClone) {
          if (j.steps.some((s) => NEEDS_HISTORY.test(s.run ?? ''))) continue;
          out.push({
            id: this.id,
            status: 'WARN',
            message: `${where(w, j)} clones the whole history (\`GIT_DEPTH: 0\`) but no script line seems to read it.`,
            evidence: [
              'No git log, describe, diff against a base, changesets, release or secret-scan command was found in the job.',
            ],
            fix: 'Drop `GIT_DEPTH: 0` so the job gets a shallow clone (or set a small `GIT_DEPTH` the tool needs).',
          });
          continue;
        }
        const full = j.steps.filter(
          (s) =>
            /^actions\/checkout@/i.test(s.uses ?? '') && (s.with['fetch-depth'] === 0 || s.with['fetch-depth'] === '0'),
        );
        if (!full.length) continue;
        const reads = j.steps.some((s) => NEEDS_HISTORY.test(`${s.run ?? ''} ${s.uses ?? ''} ${s.name ?? ''}`));
        if (reads) continue;
        out.push({
          id: this.id,
          status: 'WARN',
          message: `${where(w, j, full[0])} clones the whole history (\`fetch-depth: 0\`) but no step in the job seems to read it.`,
          evidence: [
            'No git log, describe, diff against a base, changesets, release or secret-scan step was found in the job.',
          ],
          fix: 'Drop `fetch-depth: 0` (the default fetches one commit), or keep history cheap with `filter: blob:none` if a tool needs it.',
        });
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------- serial tests

const FORCED_SERIAL: [RegExp, string][] = [
  [/(jest|vitest|test)\b.*(--runInBand|\s-i(\s|$))/, 'Jest --runInBand'],
  [/--maxWorkers[= ]1\b/, '--maxWorkers=1'],
  [/--no-file-parallelism\b/, 'Vitest --no-file-parallelism'],
  [/--poolOptions\.\w+\.single(Fork|Thread)\b/, 'Vitest single fork'],
  [/playwright test\b.*--workers[= ]1\b/, 'Playwright --workers=1'],
  [/--test-concurrency[= ]1\b/, 'node --test-concurrency=1'],
  [/pytest\b.*\s-n[= ]?0\b/, 'pytest -n 0'],
];

const serialTests: Rule = {
  id: 'tests/forced-serial',
  title: 'Tests are not forced to run one at a time',
  run(ctx) {
    const out: Finding[] = [];
    for (const w of workflows(ctx)) {
      for (const j of w.jobs) {
        for (const s of j.steps) {
          const hit = lines(s.run)
            .map((l) => FORCED_SERIAL.find(([re]) => re.test(l)))
            .find(Boolean);
          if (!hit) continue;
          const step = timingsFor(ctx, w, j).length ? stepTime(ctx, w, j, s) : null;
          out.push({
            id: this.id,
            status: 'WARN',
            message: `${where(w, j, s)} forces tests to run one at a time (${hit[1]}).${step === null ? '' : ` That step takes ${dur(step)} at p50.`}`,
            evidence: [
              'Hosted runners have at least 2 vCPUs (4 on public repositories), so one worker leaves cores idle.',
            ],
            fix: 'Match workers to the cores; if the tests share a database, give each worker its own throwaway database instead of running them serially.',
          });
        }
      }
    }
    return out;
  },
};

/** The p50 duration of one YAML step across the job's runs, matched by the label GitHub shows. */
function stepTime(ctx: AuditContext, w: Workflow, j: WfJob, s: WfStep): number | null {
  const ds: number[] = [];
  for (const r of ctx.runs) {
    if (r.workflowPath && r.workflowPath !== w.path) continue;
    for (const job of r.jobs) {
      if (!j.matches.test(job.name)) continue;
      const st = job.steps.find((x) => x.name === s.label);
      if (st?.duration != null) ds.push(st.duration);
    }
  }
  if (!ds.length) return null;
  ds.sort((a, b) => a - b);
  const k = (ds.length - 1) / 2;
  return ds[Math.floor(k)]! + (ds[Math.ceil(k)]! - ds[Math.floor(k)]!) * (k - Math.floor(k));
}

// ---------------------------------------------------------------- honesty

/** Words that mark a step or job as a check, whose failure must fail the build. */
const CHECKS =
  /\b(test|tests|spec|lint|eslint|typecheck|tsc|check|build|audit|vet|clippy|phpstan|larastan|pint|pest|phpunit|pytest|mypy|ruff|e2e|playwright|cypress|vitest|jest)\b/i;

const continueOnError: Rule = {
  id: 'honesty/continue-on-error',
  title: 'No check is allowed to fail silently',
  run(ctx) {
    const out: Finding[] = [];
    for (const w of workflows(ctx)) {
      for (const j of w.jobs) {
        const jobIsCheck =
          CHECKS.test(`${j.id} ${j.name ?? ''}`) || j.steps.some((s) => CHECKS.test(`${s.run ?? ''} ${s.name ?? ''}`));
        if (j.continueOnError !== undefined && j.continueOnError !== false) {
          out.push(
            honesty(
              j.continueOnError === true && jobIsCheck ? 'FAIL' : 'WARN',
              gitlab(ctx)
                ? `${where(w, j)} has \`allow_failure: ${j.continueOnError === true ? 'true' : '{ exit_codes }'}\`: the job can fail and the pipeline still goes green.`
                : `${where(w, j)} has \`continue-on-error: ${String(j.continueOnError)}\`: the whole job can fail and the run still goes green.`,
              gitlab(ctx),
            ),
          );
        }
        for (const s of j.steps) {
          if (s.continueOnError === undefined || s.continueOnError === false) continue;
          const isCheck = CHECKS.test(`${s.run ?? ''} ${s.name ?? ''} ${s.uses ?? ''}`);
          out.push(
            honesty(
              s.continueOnError === true && isCheck ? 'FAIL' : 'WARN',
              `${where(w, j, s)} has \`continue-on-error: ${String(s.continueOnError)}\`${isCheck ? ': a failing check would still pass.' : '.'}`,
              false,
            ),
          );
        }
      }
    }
    if (!out.length && workflows(ctx).length) {
      out.push({
        id: 'honesty/continue-on-error',
        status: 'PASS',
        message: 'No job or step is allowed to fail silently.',
        evidence: [],
      });
    }
    return out;
  },
};

function honesty(status: Status, message: string, onGitlab: boolean): Finding {
  return {
    id: 'honesty/continue-on-error',
    status,
    message,
    evidence: [],
    fix: onGitlab
      ? 'Remove allow_failure and fix what fails. If the job is truly optional, run it outside the merge request pipeline instead of hiding its result.'
      : 'Remove continue-on-error and fix what fails. If the step is truly optional, move it out of the required workflow instead of hiding its result.',
  };
}

const RETRY_ACTIONS =
  /^(nick-fields\/retry|wandalen\/wretry\.action|sergeysova\/retry-action|kamilchodola\/retry|buildkite\/retry)@|retry/i;
const RETRY_FLAGS: [RegExp, string][] = [
  [/--retries[= ]?([1-9]\d*)\b/, '--retries'],
  [/--reruns[= ]?([1-9]\d*)\b/, 'pytest --reruns'],
  [/-p\s+rerunfailures\b/, 'pytest-rerunfailures'],
  [/(jest|vitest|test)\b.*--retry[= ]?([1-9]\d*)\b/, '--retry'],
  [/--flaky-test-attempts\b/, '--flaky-test-attempts'],
];
const NETWORK = /^(curl|wget|apt-get|apt|brew|choco|gh|docker pull)\b/;
const TEST_CMD =
  /\b(npm|pnpm|yarn|bun|npx)\s+(run\s+)?(test|e2e|check)\b|\b(pytest|go test|cargo test|phpunit|pest|php artisan test|vitest|jest|playwright test|cypress run|mocha|rspec)\b/;

const retries: Rule = {
  id: 'honesty/retry',
  title: 'Checks are never retried until they pass',
  run(ctx) {
    const out: Finding[] = [];
    for (const w of workflows(ctx)) {
      for (const j of w.jobs) {
        if (j.retry && !infraOnly(j.retry)) {
          const isCheck = CHECKS.test(`${j.id} ${j.steps.map((s) => s.run ?? '').join(' ')}`);
          out.push(
            retry(
              isCheck ? 'FAIL' : 'WARN',
              `${where(w, j)} has \`retry: ${j.retry.max}\`${j.retry.when.includes('always') ? '' : ` on ${j.retry.when.join(', ')}`}: a failing job runs again until it passes, so a flaky check reports green.`,
            ),
          );
        }
        for (const s of j.steps) {
          if (s.uses && RETRY_ACTIONS.test(s.uses)) {
            out.push(retry('FAIL', `${where(w, j, s)} wraps a command in a retry action (${printable(s.uses)}).`));
            continue;
          }
          const ls = lines(s.run);
          const flag = ls
            .filter((l) => !NETWORK.test(l))
            .map((l) => RETRY_FLAGS.find(([re]) => re.test(l)))
            .find(Boolean);
          if (flag) {
            out.push(
              retry('FAIL', `${where(w, j, s)} reruns failing tests (${flag[1]}), so a flaky test reports green.`),
            );
            continue;
          }
          const text = ls.join('\n');
          const loop = /\b(until|for\s+\w+\s+in\s+(\{?1\b|\$\(seq|1 2))/.test(text) && TEST_CMD.test(text);
          if (loop) out.push(retry('WARN', `${where(w, j, s)} runs tests inside a loop, which looks like a retry.`));
        }
      }
    }
    if (!out.length && workflows(ctx).length) {
      out.push({
        id: 'honesty/retry',
        status: 'PASS',
        message: 'No step retries a check until it passes.',
        evidence: [],
      });
    }
    return out;
  },
};

function retry(status: Status, message: string): Finding {
  return {
    id: 'honesty/retry',
    status,
    message,
    evidence: ['Retry settings in test config files (for example `retries` in playwright.config) are not checked yet.'],
    fix: 'Remove the retry and treat each flaky failure as a bug: reproduce it from the failed attempt and fix the cause.',
  };
}

const timeoutPadding: Rule = {
  id: 'honesty/timeout-padding',
  title: 'Job timeouts sit close to how long jobs really take',
  run(ctx) {
    const out: Finding[] = [];
    for (const w of workflows(ctx)) {
      for (const j of w.jobs) {
        if (j.timeoutMinutes === undefined) continue;
        const rows = timingsFor(ctx, w, j);
        const p95 = Math.max(0, ...rows.map((r) => r.total.p95 ?? 0));
        if (!rows.length || p95 <= 0) continue;
        const limit = j.timeoutMinutes * 60;
        // A hang guard a few times p95 is healthy; only a limit far beyond any real run is flagged.
        if (limit <= Math.max(10 * p95, p95 + 30 * 60)) continue;
        out.push({
          id: this.id,
          status: 'WARN',
          message: `${where(w, j)} allows ${Math.round(j.timeoutMinutes)} minutes, but the job takes ${dur(p95)} at p95.`,
          evidence: [`${rows.reduce((n, r) => n + r.n, 0)} runs measured.`],
          fix: `Bring ${gitlab(ctx) ? '`timeout:`' : 'timeout-minutes'} down to about 3 times p95 (${Math.max(5, Math.ceil((3 * p95) / 60))} minutes), so a hung test fails fast instead of holding a runner.`,
        });
      }
    }
    return out;
  },
};

export const workflowRules: Rule[] = [
  cancelInProgress,
  dependencyCache,
  fullClone,
  serialTests,
  continueOnError,
  retries,
  timeoutPadding,
];
