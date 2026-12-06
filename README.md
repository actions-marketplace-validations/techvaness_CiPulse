<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg">
    <img alt="cipulse: How fast is your CI, honestly? One job split into waiting, setup, running and teardown, before and after a speed-up" src="assets/banner-light.svg" width="900">
  </picture>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/cipulse"><img alt="npm" src="https://img.shields.io/npm/v/cipulse?color=3fb950&label=npm&logo=npm"></a>
  <a href="https://github.com/marketplace/actions/cipulse-ci-speed-audit"><img alt="GitHub Marketplace" src="https://img.shields.io/badge/marketplace-cipulse-2f81f7?logo=github"></a>
  <a href="https://github.com/techvaness/CiPulse/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/techvaness/CiPulse/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <img alt="Node 20+" src="https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white">
  <img alt="No telemetry" src="https://img.shields.io/badge/telemetry-none-8b949e">
  <a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-ff69b4"></a>
</p>

<p align="center">
  <b>Measure your GitHub Actions or GitLab CI the way a pull request author feels it, then get the fix.</b><br>
  p50 and p95 of every job, split into waiting, setup and running, checked against clear budgets.<br>
  It never tells you to check less.
</p>

<p align="center">
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-what-it-reports">What it reports</a> ·
  <a href="#-budgets">Budgets</a> ·
  <a href="#-the-honesty-rules">Honesty rules</a> ·
  <a href="#-findings">Findings</a> ·
  <a href="#-the-github-action">GitHub Action</a> ·
  <a href="#-gitlab-ci">GitLab CI</a> ·
  <a href="#-roadmap">Roadmap</a>
</p>

<br>

<p align="center">
  <img alt="cipulse auditing 120 runs of a sample repository: p50 and p95 per trigger and per job, the slowest job step by step, where the time goes, an estimated bill, and four failed budgets with a fix for each" src="assets/demo.svg" width="900">
</p>

<p align="center"><sub>Real output: the demo is rendered by running cipulse itself on a seeded sample history, so it can never drift from what the tool prints.</sub></p>

---

## <img src="assets/icons/why.svg" width="24" height="24" alt=""> Why cipulse?

A slow CI costs twice: people wait for it, and then they start working around it. The usual workarounds make CI
**lie**: a retry that turns a flaky test green, a test marked skip "for now", `continue-on-error` on the step that
keeps failing, a timeout doubled until the red goes away. CI gets faster and stops telling the truth.

**cipulse measures where the time really goes, and only ever suggests removing waste:**

- **It splits every job into the four places time hides.** Waiting for a runner, setting up (checkout, toolchain,
  install, cache), running your checks, and tearing down. Most slow CI is not slow tests. It is the same
  `npm ci` paid five times without a cache.
- **It reports p50 and p95**, because a CI that is fast on average but slow one run in twenty still blocks people.
- **It checks the numbers against budgets** (a pull request result under 1 minute at p50) and tells you which lever
  usually pays first.
- **It treats a rerun that turned green as a bug**, not as noise to rerun past.

> [!TIP]
> Findings are **leads, not verdicts**. Each one carries the numbers behind it (p50, p95, how many runs) and one
> sentence on how to fix it. You decide.

## <img src="assets/icons/quick-start.svg" width="24" height="24" alt=""> Quick start

```bash
npx cipulse                                   # the origin remote of the current folder, every workflow
npx cipulse owner/repo --workflow ci.yml      # one workflow of any repository you can read
npx cipulse owner/repo -w ci.yml --runs 300   # a longer window (default 150 completed runs)
npx cipulse owner/repo --json -o ci.json      # the full report, every run included, as JSON
npx cipulse owner/repo --html -o ci.html      # a self-contained page to share: sortable tables, no network
npx cipulse compare -w ci.yml --after a1b2c3d # before and after a change, for the speed-up PR
npx cipulse gitlab:group/project              # a GitLab.com project (see GitLab CI below)
npx cipulse https://gitlab.example.org/team/app  # a self-managed GitLab
```

Or let it watch your CI every week with the [GitHub Action](#-the-github-action): `uses: techvaness/CiPulse@v0`.

No install needed. Requires Node 20 or newer and a GitHub token (see [Authentication](#-authentication-and-privacy)):
if you use the GitHub CLI and are signed in, it just works.

<details>
<summary><img src="assets/icons/options.svg" width="16" height="16" alt=""> <b>All options</b></summary>

<br>

| Option | What it does |
| :-- | :-- |
| `[repo]` | `owner/repo` or a github.com URL; `gitlab:group/project`, a GitLab https URL or ssh remote. Defaults to the `origin` remote of the current folder. |
| `-w, --workflow <file>` | A workflow file name (`ci.yml`) or id. Default: every workflow. GitHub only. |
| `-n, --runs <n>` | How many completed runs to read, newest first. Default: `150`. |
| `-f, --format <format>` | `pretty` (default), `json`, `markdown` or `html`. |
| `--json`, `--markdown`, `--html` | Shorthands for `--format`. |
| `-o, --output <file>` | Write the report to a file instead of the terminal. |
| `--fail-on <fail\|warn\|never>` | Exit with code 1 when a finding is at or above this level. Default: `fail`. |
| `-v, --verbose` | Show passing findings too. |
| `--no-cache` | Do not read or write the cache in `~/.cache/cipulse`. |
| `--no-workflows` | Do not read the workflow files: skips the YAML and honesty rules. |
| `--ci-audit-buckets` | Sort steps exactly as `ci_audit.py` does (see the [FAQ](#-faq)). |
| `--logs <n>` | GitLab: read the job logs of the newest `n` pipelines for the setup split. Default: `30`. Needs a token. |
| `--list-rules` | List every rule and exit. |

**`cipulse compare [repo] --before <date|sha> --after <date|sha>`** takes the same options. Give one point or both: runs created before the first and from the second on are compared, up to `--runs` (default 50) in each window.

**Exit codes:** `0` nothing at or above `--fail-on` · `1` a finding at or above it · `2` a usage, auth or network error.

</details>

## <img src="assets/icons/report.svg" width="24" height="24" alt=""> What it reports

| | Section | What you learn |
| :-: | :-- | :-- |
| <img src="assets/icons/pulse.svg" width="20" alt=""> | **Whole run, by trigger** | p50 and p95 wall time for `pull_request`, `push`, `schedule` and the rest: what an author actually waits for, coloured against the budget. |
| <img src="assets/icons/anatomy.svg" width="20" alt=""> | **Per job** | Waiting, setup, running and total at p50 and p95 for every job name, each against its budget. |
| <img src="assets/icons/rules.svg" width="20" alt=""> | **Slowest job, step by step** | Every step of the slowest job with its bucket and its p50 and p95, so you see which step to attack. |
| <img src="assets/icons/budgets.svg" width="20" alt=""> | **Where the time goes** | Minutes and share per bucket over every job. Waiting is shown but marked as queue time, which GitHub does not bill. |
| <img src="assets/icons/cost.svg" width="20" alt=""> | **Estimated bill** | Billed minutes per runner type (each job rounds up to a whole minute) priced with GitHub's published per-minute rates. Free on public repositories. |
| <img src="assets/icons/flaky.svg" width="20" alt=""> | **Outcomes and flakiness** | Passed, failed and cancelled runs, reruns, and reruns that turned green. |
| <img src="assets/icons/honesty.svg" width="20" alt=""> | **Findings** | FAIL, WARN or PASS for each rule, with the evidence and a fix. |

### <img src="assets/icons/anatomy.svg" width="20" height="20" alt=""> How a job is measured

<p align="center">
  <img alt="Anatomy of one job: waiting runs from created_at to started_at; setup, running and teardown are the job's steps sorted by name; total runs from started_at to completed_at and is what GitHub bills" src="assets/anatomy.svg" width="900">
</p>

| Bucket | <img src="assets/icons/dot-waiting.svg" width="10" alt=""> Waiting | <img src="assets/icons/dot-setup.svg" width="10" alt=""> Setup | <img src="assets/icons/dot-running.svg" width="10" alt=""> Running | <img src="assets/icons/dot-teardown.svg" width="10" alt=""> Teardown |
| :-- | :-- | :-- | :-- | :-- |
| **From** | job `created_at` to `started_at` | steps named like `Set up job`, `Initialize containers`, checkout, setup, cache, restore, toolchain, or starting with `install` | every other step: your actual checks | `Post ...`, `Complete job`, `Stop containers` |
| **Billed?** | no | yes | yes | yes |

A run's **wall time** runs from the run's `created_at` to the last job's `completed_at`. Jobs that were skipped are
left out. **Jobs that never ran a single step** (a billing lock, a runner label nobody serves, an invalid workflow)
are left out of every timing too, and named in a finding: they would otherwise read as impossibly fast passes.

## <img src="assets/icons/budgets.svg" width="24" height="24" alt=""> Budgets

The budgets come from the fast-honest-ci method. Pull request runs are measured (or every run, when the window has
none, and the report says so).

| What | Budget | <img src="assets/icons/dot-green.svg" width="10" alt=""> PASS | <img src="assets/icons/dot-yellow.svg" width="10" alt=""> WARN | <img src="assets/icons/dot-red.svg" width="10" alt=""> FAIL | The lever that usually pays |
| :-- | --: | :-- | :-- | :-- | :-- |
| Pull request result, p50 | **1 min** | at or under | up to 1.5x | over 1.5x | fix the biggest bucket first |
| Pull request result, p95 | **2 min** | at or under | up to 1.5x | over 1.5x | the same, one change at a time |
| Waiting for a runner, per job p50 | **5 s** | at or under | up to 7.5 s | over 7.5 s | `concurrency: cancel-in-progress`, then faster runners |
| Setup, per job p50 | **15 s** | at or under | up to 22.5 s | over 22.5 s | a dependency cache seeded from main, a blobless clone |
| Slowest job, p50 | **35 s** | at or under | up to 52.5 s | over 52.5 s | parallel jobs, no repeated compiles, tests matched to cores |

> [!NOTE]
> Why FAIL only at 50% over? A wall clock is itself noisy. Failing on a clear break and tracking p95 drift as a
> trend keeps the budget honest without making the budget check flaky.

## <img src="assets/icons/honesty.svg" width="24" height="24" alt=""> The honesty rules

These outrank speed, in cipulse's findings and in this project:

1. **Never hide failures.** No retries, no wider timeouts, no skipped or quarantined tests, no `continue-on-error`.
   A check that needs a retry has a bug: find it.
2. **Never check less.** Lint rules, type strictness and required checks only stay or grow. Speed comes from doing
   the same checks with less waste.
3. **The full suite runs before anything reaches main.**

cipulse will never suggest a fix that breaks one of them, and it reads your workflow files to catch the ways CI
is made to lie: `continue-on-error` on a check, retry actions and test-runner retry flags, retry loops, and
timeouts padded far above any real run.

| Pattern in the workflow | <img src="assets/icons/dot-red.svg" width="10" alt=""> FAIL | <img src="assets/icons/dot-yellow.svg" width="10" alt=""> WARN |
| :-- | :-- | :-- |
| `continue-on-error` | literally `true` on a test, lint, typecheck, build or audit step or job | an expression, or a step that checks nothing (a notification) |
| Retries | a retry action (`nick-fields/retry` and friends), `--retries=2`, `--reruns`, `retry: 2` | a shell loop that reruns a test command |
| `timeout-minutes` | | above 10x the job's p95 and 30 minutes over it |

Network retries (`curl --retry`, `wget --tries`) and `--retries=0` are fine and pass. The timeout rule is a WARN,
not a FAIL: a generous hang guard hides nothing on its own, it only lets a hung job burn minutes.

## <img src="assets/icons/rules.svg" width="24" height="24" alt=""> Findings

| | Rule | Reads | Fires when |
| :-: | :-- | :-- | :-- |
| <img src="assets/icons/pulse.svg" width="16" alt=""> | `runs/never-ran` | runs | Runs ended before any job ran a step. FAIL when none in the window ran. |
| <img src="assets/icons/budgets.svg" width="16" alt=""> | `budget/pr-p50` | runs | Pull request wall time at p50 is over 1 minute. |
| <img src="assets/icons/budgets.svg" width="16" alt=""> | `budget/pr-p95` | runs | Pull request wall time at p95 is over 2 minutes. |
| <img src="assets/icons/budgets.svg" width="16" alt=""> | `budget/waiting` | jobs | A job waits more than 5 s for a runner at p50. |
| <img src="assets/icons/budgets.svg" width="16" alt=""> | `budget/setup` | jobs, steps | A job spends more than 15 s on setup at p50. |
| <img src="assets/icons/budgets.svg" width="16" alt=""> | `budget/slowest-job` | jobs | The slowest job takes more than 35 s at p50. |
| <img src="assets/icons/anatomy.svg" width="16" alt=""> | `work/repeated-install` | steps | Each run installs dependencies in 2 or more jobs, over 15 s each at p50. |
| <img src="assets/icons/anatomy.svg" width="16" alt=""> | `work/long-pole` | jobs | Jobs are queued only when one slow job (over 35 s) finishes, in at least half the runs. |
| <img src="assets/icons/ci.svg" width="16" alt=""> | `workflow/cancel-in-progress` | YAML | A pull request workflow does not cancel a run that a newer push superseded. |
| <img src="assets/icons/ci.svg" width="16" alt=""> | `workflow/dependency-cache` | YAML, jobs | A job runs `npm ci`, `pnpm install`, `pip install`, `composer install` or `bundle install` with no cache. |
| <img src="assets/icons/ci.svg" width="16" alt=""> | `workflow/full-clone` | YAML | `fetch-depth: 0` where no step reads the history (tags, changelogs, gitleaks and affected builds are recognised). |
| <img src="assets/icons/ci.svg" width="16" alt=""> | `tests/forced-serial` | YAML, steps | `--runInBand`, `--workers=1`, `--no-file-parallelism` or similar on a runner with more cores. |
| <img src="assets/icons/honesty.svg" width="16" alt=""> | `honesty/continue-on-error` | YAML | A check may fail without failing the run. |
| <img src="assets/icons/honesty.svg" width="16" alt=""> | `honesty/retry` | YAML | Failing tests or steps are retried until they pass. |
| <img src="assets/icons/honesty.svg" width="16" alt=""> | `honesty/timeout-padding` | YAML, jobs | `timeout-minutes` is far above any real run. |
| <img src="assets/icons/flaky.svg" width="16" alt=""> | `flaky/rerun-green` | runs, attempts | A run failed, was rerun, and passed. |
| <img src="assets/icons/flaky.svg" width="16" alt=""> | `flaky/same-sha-flip` | runs | The same commit failed in one run and passed in a later run of the same workflow (scheduled and Dependabot runs, which check the outside world, are left out). |

The YAML rules read `.github/workflows` from your checkout when it is the repository being audited, or through the
GitHub API at the newest run's commit otherwise. The report says which (`2 workflow files read from local
checkout`), so a silent rule is never mistaken for a passing one. Run `npx cipulse --list-rules` for the current list.

## <img src="assets/icons/cost.svg" width="24" height="24" alt=""> The cost estimate

GitHub bills hosted runners per job, rounding each job up to a whole minute, at a per-minute rate per runner type.
cipulse uses the published rates for standard runners (checked 2026-12-06):

| Runner | Labels | USD per minute |
| :-- | :-- | --: |
| Linux x64 | `ubuntu-latest`, `ubuntu-24.04`, ... | 0.006 |
| Linux arm64 | `ubuntu-24.04-arm`, ... | 0.005 |
| Windows | `windows-latest`, `windows-2025`, ... | 0.010 |
| macOS | `macos-latest`, `macos-15`, ... | 0.062 |
| Self-hosted | `self-hosted` | not billed |
| Larger or custom | anything else | counted in minutes, not priced |

Standard runners are free on public repositories, and the report says so. It is labelled an **estimate**: included
minutes, discounts and larger-runner sizes are not visible through the API. GitLab counts compute minutes instead:
see [GitLab CI](#-gitlab-ci).

## <img src="assets/icons/auth.svg" width="24" height="24" alt=""> Authentication and privacy

- **Token:** `GITHUB_TOKEN`, then `GH_TOKEN`, then `gh auth token`. Read access to Actions is enough. The token is
  sent only as a header to `api.github.com`, never printed or logged, and scrubbed from every error message.
- **GitLab token:** `GITLAB_TOKEN`, then `glab config get token`. It goes only to the GitLab host you audit (a
  GitHub token is never sent there, and http is refused). Optional for public projects.
- **Network:** read-only calls to `https://api.github.com` and nowhere else. Pagination links are checked too.
  No telemetry.
- **Speed:** 8 requests at a time, waiting politely when GitHub's rate limit runs out. Answers are cached in
  `~/.cache/cipulse` with their ETags; the jobs of a finished run never change, so a repeat audit of 150 runs
  takes seconds. `--no-cache` turns it off.
- **Untrusted names:** job and step names come from workflow files that anyone can edit in a fork pull request.
  They reach your terminal without escape sequences, and stay escaped in JSON.

The full list of guarantees is in [SECURITY.md](SECURITY.md).

## <img src="assets/icons/compare.svg" width="24" height="24" alt=""> Before and after: `cipulse compare`

Every speed-up should arrive as one small pull request with numbers from real runs. Merge the change, let a few
runs finish, then:

```bash
npx cipulse compare -w ci.yml --after a1b2c3d                      # runs before that commit landed vs from it on
npx cipulse compare -w ci.yml --before 2026-11-15 --after 2026-11-22 --markdown
```

A point is a date (`2026-11-15`, or a full ISO time) or a commit SHA, which is read as the time it was committed.
`--markdown` prints a table to paste straight into the pull request (illustrative numbers):

> ## CI before and after: acme/shop
>
> | | Before | After | Change |
> | :-- | --: | --: | :-- |
> | Result p50 (what the author waits for) | 4m 51s | 2m 02s | -2m 49s (-58%) ⬇️ |
> | Worst setup p50 | 1m 24s | 12s | -1m 12s (-86%) ⬇️ |
> | Billed minutes per run | 12.4 | 7.1 | -5.3 (-43%) ⬇️ |
> | FAIL findings | 5 | 3 | -2 (-40%) ⬇️ |
>
> - [ ] Nothing is checked less: the same jobs, tests, lint rules and required checks ran in both windows.

The checklist line is the point: the reviewer confirms the speed came from removing waste. cipulse notes windows
under 10 runs (p95 is noise there) and any job that appears in only one window.

## <img src="assets/icons/formats.svg" width="24" height="24" alt=""> Reports to share

| Format | Use it for | Safe with hostile job names? |
| :-- | :-- | :-- |
| `pretty` | your terminal | control characters are stripped |
| `--json` | scripts and dashboards: everything, every run included | escaped, including U+2028 |
| `--markdown` | a job summary, an issue or a pull request comment | links, HTML, `@mentions` and pipes are neutralised |
| `--html` | a page to send someone: one file, no network | data rendered as text only, under a strict CSP |

<p align="center">
  <img alt="The cipulse HTML report: tiles for the pull request p50 and p95, the slowest job, the estimated bill and the findings; a stacked bar of where the time goes; and a sortable per-job table" src="assets/html-report.png" width="900">
</p>

The HTML report is a single file with no external requests: tiles, a bar of where the time goes, sortable tables
(click a header, or use the keyboard) with a sticky header and three densities, a step by step table of the slowest
job, and findings you can filter and search. Its only script is allowed by hash in the Content Security Policy.

## <img src="assets/icons/ci.svg" width="24" height="24" alt=""> The GitHub Action

Run cipulse on a schedule and let it watch your CI for you. Every run writes the report to the job summary, and
one issue opens when the pull request p95 drifts more than 50% past its budget, is updated while it stays there,
and closes itself once it is back.

<p align="center">
  <img alt="The cipulse action on a weekly schedule: p95 rises past 3 minutes in week 3 and it opens an issue, updates it in weeks 4 and 5, and closes it in week 6 when p95 is down to 2m 30s. Every run also writes the job summary, annotations, outputs and report files." src="assets/action.svg" width="900">
</p>

```yaml
# .github/workflows/ci-speed.yml
name: CI speed
on:
  schedule: [{ cron: '0 7 * * 1' }] # Monday morning
  workflow_dispatch:
permissions:
  contents: read # the workflow files, for the YAML and honesty rules
  actions: read # runs and jobs
  issues: write # the one issue; leave it out together with `issue: never`
jobs:
  cipulse:
    runs-on: ubuntu-latest
    steps:
      - uses: techvaness/CiPulse@v0 # or pin a full commit SHA, as you should for any action
        with:
          workflow: ci.yml
```

No checkout needed: the action reads the workflow files through the API. It runs on Node 24 from one bundled file,
with no `npm install` at run time.

<details>
<summary><img src="assets/icons/options.svg" width="16" height="16" alt=""> <b>Inputs and outputs</b></summary>

<br>

| Input | Default | What it does |
| :-- | :-- | :-- |
| `workflow` | every workflow | A workflow file name (`ci.yml`) or id. |
| `runs` | `150` | How many completed runs to read, newest first. |
| `issue` | `drift` | `drift`: keep one issue open while the pull request p95 is more than 50% over budget. `fail`: while any finding fails. `never`: no issue (then `issues: write` is not needed). |
| `fail-on` | `never` | Fail the step when a finding is at `fail` or `warn` or above. |
| `summary` | `true` | Write the markdown report to the job summary. |
| `workflow-rules` | `true` | Read the workflow files for the YAML and honesty rules. |
| `repo` | this repository | Audit another repository (`owner/repo`); pass a `token` that can read it. |
| `token` | `github.token` | The token. It is never printed. |

| Output | What it holds |
| :-- | :-- |
| `pr-p50`, `pr-p95` | Pull request result time in seconds, measured exactly as the budgets are. |
| `fails`, `warns` | How many findings failed and warned. |
| `report-json`, `report-html` | Paths of the full reports, ready for `actions/upload-artifact`. |
| `issue` | The number of the issue it opened, updated or closed, if any. |

Gate pull requests on it, or keep the HTML report of every audit:

```yaml
      - uses: techvaness/CiPulse@v0
        id: cipulse
        with: { workflow: ci.yml, issue: never, fail-on: fail }
      - uses: actions/upload-artifact@v4
        if: always()
        with: { name: cipulse-report, path: '${{ steps.cipulse.outputs.report-html }}' }
```

FAIL and WARN findings also show as annotations on the run. When the token cannot write issues (a pull request
from a fork, or `issues: write` left out) the action warns and carries on: the audit never fails for it.

</details>

cipulse audits its own CI with the action: see the `dogfood` job in [`.github/workflows/ci.yml`](.github/workflows/ci.yml).
Prefer the CLI in a step of your own? `npx -y cipulse@0 "${{ github.repository }}" -w ci.yml --markdown --fail-on never >> "$GITHUB_STEP_SUMMARY"` does the same without the issue.

<details>
<summary><img src="assets/icons/library.svg" width="16" height="16" alt=""> <b>JSON output and library use</b></summary>

<br>

`--json` prints everything the terminal shows, plus every run with its jobs and steps (trimmed here, from the demo run):

```jsonc
{
  "tool": "cipulse",
  "repo": "acme/shop",
  "workflow": "ci.yml",
  "window": { "runs": 120, "measured": 120, "from": "2026-11-06", "to": "2026-12-05" },
  "byTrigger": [{ "event": "pull_request", "n": 84, "p50": 290.5, "p95": 321 }],
  "jobs": [{ "name": "Unit tests", "n": 120, "waiting": { "p50": 3 }, "setup": { "p50": 50 } }],
  "cost": { "minutes": 1483, "usd": 8.9, "publicRepo": false },
  "flakiness": { "rerunsGreen": [47100000116] },
  "findings": [{ "id": "budget/setup", "status": "FAIL", "evidence": ["..."], "fix": "..." }],
  "runs": [ /* every run, job and step */ ]
}
```

The same pieces are exported for scripts:

```ts
import { createClient, collect, buildReport, loadRemote, markdown } from 'cipulse';

const client = createClient({ token: process.env.GITHUB_TOKEN! });
const { runs, publicRepo } = await collect(client, { repo: 'owner/repo', workflow: 'ci.yml', runs: 150 });
const workflows = await loadRemote(client, 'owner/repo', runs[0]!.headSha, 'ci.yml');
console.log(markdown(buildReport({ repo: 'owner/repo', workflow: 'ci.yml', runs, publicRepo, workflows })));
```

</details>

## <img src="assets/icons/gitlab.svg" width="24" height="24" alt=""> GitLab CI

New in v1.0: the same audit, the same budgets and the same honesty rules for GitLab pipelines, on GitLab.com or a
self-managed instance. Point cipulse at a project, or run it in a checkout whose `origin` is on a GitLab host.

```bash
npx cipulse gitlab:fdroid/fdroidserver             # GitLab.com, public: works without a token
GITLAB_TOKEN=glpat-... npx cipulse                 # the origin remote, with job logs for the setup split
npx cipulse https://gitlab.example.org/team/app    # a self-managed instance (https only)
npx cipulse compare gitlab:group/app --after a1b2c3d --markdown
```

<p align="center">
  <img alt="cipulse auditing 30 GitLab pipelines of the public fdroid/fdroidserver project without a token: p50 and p95 per trigger and per job, compute minutes per hosted runner, and findings from .gitlab-ci.yml with fixes" src="assets/demo-gitlab.svg" width="900">
</p>

<p align="center"><sub>Real output: 30 public pipelines of fdroid/fdroidserver, recorded anonymously and replayed offline by <code>npm run assets</code>.</sub></p>

### How GitLab maps onto the report

| In the report | On GitHub | On GitLab |
| :-- | :-- | :-- |
| <img src="assets/icons/dot-running.svg" width="10" height="10" alt=""> run | a workflow run | a pipeline (finished ones: success, failed, canceled) |
| <img src="assets/icons/dot-running.svg" width="10" height="10" alt=""> trigger | `pull_request`, `push`, ... | the pipeline `source`: `merge_request_event`, `push`, `schedule`, ... |
| <img src="assets/icons/dot-waiting.svg" width="10" height="10" alt=""> waiting | job created to started | `queued_duration`: time pending for a runner |
| <img src="assets/icons/dot-setup.svg" width="10" height="10" alt=""> setup | setup steps and installs | runner sections: `prepare_executor`, `get_sources`, `restore_cache`, `download_artifacts`, ... |
| <img src="assets/icons/dot-running.svg" width="10" height="10" alt=""> running | the other steps | `step_script` (your `before_script` and `script`) |
| <img src="assets/icons/dot-teardown.svg" width="10" height="10" alt=""> teardown | post steps | `after_script`, `archive_cache`, `upload_artifacts_*` |
| <img src="assets/icons/dot-yellow.svg" width="10" height="10" alt=""> rerun | a new run attempt | a retried job: `include_retried` shows the failed try next to the green one |

The setup split comes from the section markers GitLab Runner writes into every job log. GitLab only serves job
logs to signed-in users, so:

| | No token (public projects) | `GITLAB_TOKEN` with `read_api` |
| :-- | :--: | :--: |
| Pipeline and job times, p50 and p95, waiting, budgets | ✅ | ✅ |
| Flakiness, reruns, never-started pipelines | ✅ | ✅ |
| `.gitlab-ci.yml` rules and honesty rules | ✅ | ✅ |
| Compute minutes | ✅ | ✅ |
| Setup, running and teardown per job | shown as `-`, never as zero | ✅ newest `--logs` pipelines |
| Private projects | | ✅ |

Without logs the split is reported as unknown, and `runs/no-logs` says why: cipulse never passes a missing number
off as a fast one. Logs are read once, kept in memory only, never cached on disk, and capped at 8 MB per job.

### What it reads in `.gitlab-ci.yml`

`extends` (also chained), `default:`, `inherit:`, hidden `.jobs`, `parallel` and `parallel:matrix` job names.
`include:` is not followed: the report says how many includes it skipped, so a quiet report on a mostly-included
pipeline is not mistaken for a clean one.

| Rule | GitLab keyword it checks |
| :-- | :-- |
| `workflow/cancel-in-progress` | `interruptible: true` on every job of a merge request pipeline |
| `workflow/dependency-cache` | installs (`npm ci`, `pip install`, `composer install`, ...) with no `cache:` |
| `workflow/full-clone` | `GIT_DEPTH: 0` when no script reads history |
| `honesty/continue-on-error` | `allow_failure: true` or `exit_codes` (manual jobs are left alone) |
| `honesty/retry` | `retry:` on a check job; retries limited to runner and infrastructure failures pass |
| `honesty/timeout-padding` | `timeout:` far above the job's measured p95 |

### Compute minutes

On GitLab.com, jobs on GitLab-hosted runners use compute minutes: job time times the runner's cost factor
(checked 2026-12-06). cipulse prices them at the additional-minute rate, $10 per 1,000; minutes inside your plan's
monthly quota (400 on Free) cost nothing, and the report says so.

| Hosted runner tag | Factor |
| :-- | --: |
| `saas-linux-small-amd64` (also untagged jobs), `saas-linux-small-arm64`, `saas-windows-medium-amd64` | 1 |
| `saas-linux-medium-amd64`, `saas-linux-medium-arm64` | 2 |
| `saas-linux-large-amd64`, `saas-linux-large-arm64` | 3 |
| `saas-linux-xlarge-amd64`, `saas-macos-medium-m1` | 6 |
| `saas-linux-2xlarge-amd64`, `saas-macos-large-m2pro` | 12 |
| your own project or group runners, any self-managed instance | 0 |

Projects in the GitLab for Open Source program use half; a tag cipulse does not know is counted in minutes, not priced.

<details>
<summary><img src="assets/icons/library.svg" width="16" height="16" alt=""> <b>As a library</b></summary>

<br>

```ts
import { gitlabSession, gitlabReport, parseGitlab, markdown } from 'cipulse';

const target = parseGitlab('gitlab:group/project')!;
const session = gitlabSession(target, { env: process.env, exec: () => '' });
const report = await gitlabReport(session, target, { runs: 150, logs: 30, workflows: true, cwd: '.', exec: () => '' });
console.log(markdown(report));
```

</details>

## <img src="assets/icons/faq.svg" width="24" height="24" alt=""> FAQ

<details>
<summary><b>Is <code>Run npm ci</code> setup or running?</b></summary>

<br>

Setup, since v0.2. The `ci_audit.py` script cipulse grew from only counted steps whose name starts with `install`,
so an unnamed `run: npm ci` (shown by GitHub as `Run npm ci`) landed in running and hid the biggest setup cost.
cipulse now also counts the usual install commands (`npm ci`, `pnpm install`, `yarn`, `pip install`, `poetry
install`, `composer install`, `bundle install`, `go mod download`, `apt-get`, `playwright install`) as setup. To
reproduce the script's numbers exactly, pass `--ci-audit-buckets`: the parity tests run that way.

</details>

<details>
<summary><b>Why are some runs "left out"?</b></summary>

<br>

A run whose jobs never ran a single step measured nothing: GitHub stopped it before it started (often a billing or
spending limit). Counting it would make CI look fast. cipulse leaves it out of the timings and reports it as
`runs/never-ran`, so you notice.

</details>

<details>
<summary><b>Does it work for GitLab CI, CircleCI or Buildkite?</b></summary>

<br>

GitHub Actions and, since v1.0, GitLab CI (GitLab.com and self-managed): see [GitLab CI](#-gitlab-ci). CircleCI
and Buildkite are not supported yet; the rules only see a provider-neutral report, so adding one is a collector and
a set of fixtures.

</details>

<details>
<summary><b>Will it ever suggest retries or skipping tests to get under budget?</b></summary>

<br>

No. That is the one rule of this project. If you find a finding that does, it is a bug: please report it.

</details>

## <img src="assets/icons/roadmap.svg" width="24" height="24" alt=""> Roadmap

- [x] **v0.1:** parity with `ci_audit.py`, budgets, flakiness, the cost estimate, pretty and JSON output.
- [x] **v0.2:** workflow YAML rules (`cancel-in-progress`, dependency cache, needless full clones, forced serial
      tests), honesty flags (`continue-on-error`, retries, padded timeouts), repeated installs, the long pole,
      `cipulse compare --before --after`, and markdown and HTML reports.
- [x] **v0.3:** the GitHub Action: scheduled audits, the job summary, annotations, outputs, and one issue that
      opens when p95 drifts 50% past budget and closes itself when it is back.
- [x] **v1.0:** GitLab CI behind the same rule API: pipelines, retried jobs, the setup split from job log sections,
      compute minutes, and the `.gitlab-ci.yml` rules, on GitLab.com and self-managed instances.
- [ ] **Next:** the action posting to GitLab (a scheduled pipeline job and an issue), and CircleCI.

## <img src="assets/icons/contribute.svg" width="24" height="24" alt=""> Contributing

Most contributions are one rule and one test, and the whole suite runs offline against recorded fixtures: no
token needed. Start with [CONTRIBUTING.md](CONTRIBUTING.md). Found a number that looks wrong?
[Open a report](https://github.com/techvaness/CiPulse/issues/new?template=false_positive.yml): the step names
involved become the regression test.

## <img src="assets/icons/star.svg" width="24" height="24" alt=""> Related

- [prodready](https://github.com/techvaness/ProdReady-Cli): score how ready a repository is for production (CI,
  tests, error tracking, health checks and more). cipulse is its sibling for CI speed.

## <img src="assets/icons/license.svg" width="24" height="24" alt=""> License

[MIT](LICENSE). Icons from [Lucide](https://lucide.dev) (ISC).
