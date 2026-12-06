# Changelog

## 0.1.0 (unreleased)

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
