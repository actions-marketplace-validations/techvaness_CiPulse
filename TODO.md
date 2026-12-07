# TODO

## Before the first release (needs the owner)

- [ ] **GitHub billing lock** on the techvaness account: Actions jobs end before any step runs, so CI (and the
      dogfood audit) cannot run on this repository until it is fixed under Settings, Billing and plans. cipulse
      itself reports it as `runs/never-ran` on ProdReady-Cli.
- [x] First commit pushed to github.com/techvaness/CiPulse (2026-12-06).
- [x] 0.1.0 published to npm from this PC (2026-12-06, owner decision: it skipped the CI gate). npm's staged
      publishing also left a `0.0.0-stage` placeholder; optionally hide it with
      `npm deprecate cipulse@0.0.0-stage "placeholder, use 0.1.0 or later"` (needs the one-time password).
- [ ] Then set up npm trusted publishing for `release.yml` (environment `npm`). The workflow now skips a version
      that is already on npm, so tagging `v0.1.0`, `v0.2.0` or `v0.3.0` after publishing from this PC is safe.
- [ ] Ruleset on `main`: no force pushes or deletion; require the 4 `check` jobs once CI runs.
- [ ] Private vulnerability reporting (Settings, Code security), and a `v*` tag ruleset.
- [ ] Social preview image from `assets/banner-dark.svg`.

## v0.1 follow-ups

- [ ] Run on the owner's other repositories (Lawnovus, SwapSmart, Akyedie) and record each false lead as a fixture.
      SchoolMGT (PGFSC, private) was audited: parity holds on 111 runs, and its 4 never-started runs are reported.
- [ ] Dogfood gate: the self-audit now writes markdown to the summary; once there is enough history, make it fail
      CI on `--fail-on fail`.
- [ ] A terminal GIF fallback for clients that do not animate SVG (the npm website).

## v0.2

- [x] Setup classifier with install commands; `--ci-audit-buckets` keeps the old split for parity.
- [x] Workflow YAML rules, honesty rules, `work/repeated-install`, `work/long-pole`.
- [x] `cipulse compare`, markdown and HTML reporters.
- [x] Tried on SchoolMGT, SwapSmart and cipulse itself (2026-12-06). False leads fixed with tests: Dependabot
      `dynamic` runs counted as flaky, `npm install -g` counted as a dependency install, every job created after
      another counted as waiting on it, one cache finding per job.
- [x] 0.2.0 published to npm from this PC (2026-12-06, owner's one-time password). Do not tag `v0.2.0` either:
      the release workflow would try to publish it again.
- [ ] `budget/slowest-job` without `-w` can name a Dependabot job; consider leaving `dynamic` runs out of budgets.
- [ ] `tests/forced-serial` cannot see a serial setting in a config file (`vitest.config`, `jest.config`).

## v0.3

- [x] GitHub Action (`action.yml`, `src/action.ts`, bundled to `action/index.js` on Node 24): job summary,
      annotations, outputs, JSON and HTML report files, and one issue per workflow that opens on p95 drift (or any
      FAIL), updates, and closes itself. The dogfood job runs it with `uses: ./`.
- [x] 0.3.0 on npm and on the GitHub Marketplace (2026-12-06): release `v0.3.0`, major tag `v0` at the same
      commit, listing https://github.com/marketplace/actions/cipulse-ci-speed-audit. The release workflow the tag
      started was stopped by the billing lock; npm already had 0.3.0, so nothing is missing.
- [ ] After the billing lock is fixed: watch the dogfood job run the action for real, then switch it to
      `issue: drift` with `issues: write`.
- [x] A Marketplace badge in the README.

## v1.0

- [x] GitLab CI (2026-12-06): pipelines, retried jobs, setup from log sections, compute minutes, `.gitlab-ci.yml`
      rules, compare, self-managed hosts. Tried live on gitlab.com fdroid/fdroidserver (60 pipelines, anonymous).
- [x] 1.0.0 published to npm (2026-12-07). Tags `v1.0.0` and `v1` pushed at the release commit; `v0` stays at
      0.3.0. Still to do by hand: a Marketplace release from tag `v1.0.0` (Releases, Draft a new release).
- [ ] Try it with a `GITLAB_TOKEN` on a real project to see the setup split on live logs (tests use synthetic logs).
- [ ] `include:` is counted, not followed: follow `local:` includes from the checkout.
- [ ] A GitLab counterpart of the action: a scheduled pipeline job that writes the report as an artifact and keeps
      one issue.

## Later

- [ ] CircleCI and Buildkite collectors.

## Engineering floor notes

- Error tracking, health checks and uptime monitoring do not apply: cipulse is a CLI with no server, and it is
  deliberately telemetry-free. Crashes surface as exit code 2 with a scrubbed message and as bug reports.
- Staging does not apply for the same reason; tests run fully offline against fixtures.
