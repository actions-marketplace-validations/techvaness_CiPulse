# Changelog

## 1.0.0 (2026-12-06)

**GitLab CI**, behind the same rule API as GitHub Actions: `npx cipulse gitlab:group/project`, a GitLab URL, or a
checkout whose `origin` is on a GitLab host. GitLab.com and self-managed instances (https only).

- Pipelines are runs and the pipeline `source` is the trigger, so budgets are checked on merge request pipelines.
  Waiting is the job's `queued_duration`.
- Retried jobs are read with `include_retried`: a job that failed and passed on retry counts as a rerun that turned
  green, exactly like a GitHub re-run.
- The setup split comes from the runner sections in job logs (`prepare_executor`, `get_sources`, `restore_cache`,
  `step_script`, `after_script`, ...). Logs need a token (`GITLAB_TOKEN` with `read_api`, or `glab`), are read for
  the newest `--logs` pipelines (default 30), and stay in memory. Without them, setup is shown as unknown, never as
  zero, and the new `runs/no-logs` finding says why.
- Compute minutes per GitLab-hosted runner tag, with the cost factors checked 2026-12-06, priced at $10 per 1,000
  additional minutes. Your own runners and self-managed instances cost no minutes.
- `.gitlab-ci.yml` is read (with `extends`, `default:`, `inherit:`, `parallel` and matrix names; `include:` is
  counted, not followed) and the workflow and honesty rules speak GitLab: `interruptible`, `cache:key:files`,
  `GIT_DEPTH: 0`, `allow_failure`, `retry:` (infrastructure-only retries pass) and `timeout:`.
- `cipulse compare` works on GitLab, with commit points looked up on the GitLab host.
- Reports say "merge request", "pipeline" and "compute minutes" for GitLab, and the HTML footer names the host
  that was read.

**Also**

- Reports carry `provider` and `host` (JSON adds two fields; nothing else changes for GitHub).
- An error names the host that answered (`api.github.com rejected the token`) instead of always "GitHub".
- The README demo has a GitLab twin, rendered from 30 recorded public pipelines of fdroid/fdroidserver.
- `scripts/record-gitlab-fixture.mjs` records a public GitLab project anonymously.

## 0.3.0 (2026-12-06)

**The GitHub Action.** `uses: techvaness/CiPulse@v0` on a schedule:

- Writes the markdown report to the job summary, and every FAIL and WARN finding as an annotation.
- Outputs `pr-p50`, `pr-p95`, `fails`, `warns`, `issue`, and the paths of full JSON and HTML reports for
  `actions/upload-artifact`.
- Keeps one issue per workflow: it opens when the pull request p95 is more than 50% over its budget (`issue:
drift`, the default) or when any finding fails (`issue: fail`), is updated on every run, and closes itself with a
  comment once the condition clears. Without `issues: write` it warns and carries on.
- `fail-on` gates the step when you want it to (default `never`).
- Runs on Node 24 from one bundled file: no npm install at run time, and CI checks the bundle matches the source.
- Hostile job and step names cannot forge workflow commands, and the token is never printed.

**Also**

- The release workflow skips npm when the version is already published and keeps an existing GitHub release, so a
  Marketplace release and a tag can coexist with publishing from a maintainer's machine.
- cipulse's own CI audits itself with the action (`uses: ./`).

## 0.2.0 (2026-12-06)

cipulse now reads your workflow files, and shows the numbers a speed-up pull request needs.

**Workflow rules** (from the checkout when it is the audited repository, else through the API at the newest run's
commit; the report says which, and `--no-workflows` skips them)

- `workflow/cancel-in-progress`: a pull request workflow that keeps running after a newer push.
- `workflow/dependency-cache`: `npm ci`, `pnpm install`, `pip install`, `composer install` or `bundle install` with
  no cache, one finding per workflow. Global tool installs (`npm install -g`) are not counted.
- `workflow/full-clone`: `fetch-depth: 0` where no step reads the history.
- `tests/forced-serial`: `--runInBand`, `--workers=1` and friends, with the step's p50.

**Honesty rules**

- `honesty/continue-on-error`: FAIL when a check step or job is literally allowed to fail, WARN otherwise.
- `honesty/retry`: FAIL for retry actions and test-runner retry flags, WARN for shell retry loops. Network retries
  (`curl --retry`) pass.
- `honesty/timeout-padding`: WARN when `timeout-minutes` is above 10x the job's p95 and 30 minutes over it. The
  plan said FAIL; a padded hang guard hides no failure by itself, so it warns.

**Run data rules**

- `work/repeated-install`: dependencies installed in 2 or more jobs of every run, over 15 s each.
- `work/long-pole`: one slow job the others are queued behind, found from job timestamps.

**Compare and reports**

- `cipulse compare --before <date|sha> --after <date|sha>`: result p50 and p95, slowest job, worst setup and
  waiting, billed minutes and cost per run, reruns and findings, per job, with notes on small windows and changed
  jobs. Uses GitHub's `created` filter, so only the two windows are read.
- `--markdown` (escaped for job summaries, issues and pull requests) and `--html` (one file, no network, sortable
  tables, strict CSP) for both commands.

**Changed**

- Install commands (`Run npm ci`, `Run pnpm install`, `Run pip install` and more) now count as setup. Pass
  `--ci-audit-buckets` for the exact `ci_audit.py` split; the parity tests use it.
- `flaky/same-sha-flip` leaves out scheduled and Dependabot (`dynamic`) runs, which check the outside world on an
  unchanged commit, and shortens long run lists.
- The report header says where the workflow files came from.

## 0.1.0 (2026-12-06)

First release: a port of the fast-honest-ci `ci_audit.py` script to a TypeScript CLI, with budgets, flakiness and
a cost estimate.

**Measuring**

- `npx cipulse [owner/repo]` reads the last `--runs` completed runs (default 150) of one `--workflow` or of every
  workflow, using the `origin` remote of the current folder when no repository is given.
- Every job is split into waiting, setup, running and teardown, and reported at p50 and p95 per trigger and per
  job, with a step by step breakdown of the slowest job. The numbers match `ci_audit.py` to within 1 second on
  the same data (tested on recorded fixtures and on a 111 run private history).
- Jobs that never ran a step (a billing lock, a missing runner, an invalid workflow) are left out of the timings
  and reported as `runs/never-ran`, instead of passing as impossibly fast runs.
- Where the time goes, and an estimated bill from GitHub's per-minute rates (each job rounded up to a minute; free
  for standard runners on public repositories; larger runners counted but not priced).

**Findings**

- Budgets: `budget/pr-p50` (1 min), `budget/pr-p95` (2 min), `budget/waiting` (5 s), `budget/setup` (15 s) and
  `budget/slowest-job` (35 s). WARN over budget, FAIL when 50% over.
- Flakiness: `flaky/rerun-green` (a rerun that turned green) and `flaky/same-sha-flip` (a commit that failed, then
  passed), reported as bugs to investigate.

**Output and safety**

- Pretty terminal output and `--json`, `-o` to write a file, `--fail-on` with exit codes 0, 1 and 2.
- The token (from `GITHUB_TOKEN`, `GH_TOKEN` or `gh auth token`) is never printed and is scrubbed from errors.
  Requests go only to api.github.com, 8 at a time, with rate-limit backoff and an ETag cache in `~/.cache/cipulse`.
- Job and step names reach the terminal without escape sequences.
