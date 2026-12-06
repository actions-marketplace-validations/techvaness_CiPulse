# TODO

## Before the first release (needs the owner)

- [ ] **GitHub billing lock** on the techvaness account: Actions jobs end before any step runs, so CI (and the
      dogfood audit) cannot run on this repository until it is fixed under Settings, Billing and plans. cipulse
      itself reports it as `runs/never-ran` on ProdReady-Cli.
- [x] First commit pushed to github.com/techvaness/CiPulse (2026-12-06).
- [x] 0.1.0 published to npm from this PC (2026-12-06, owner decision: it skipped the CI gate). npm's staged
      publishing also left a `0.0.0-stage` placeholder; optionally hide it with
      `npm deprecate cipulse@0.0.0-stage "placeholder, use 0.1.0 or later"` (needs the one-time password).
- [ ] Then set up npm trusted publishing for `release.yml` (environment `npm`). Every later version ships only by
      tag through the release workflow. Do not tag `v0.1.0`: the workflow would try to publish it again.
- [ ] Ruleset on `main`: no force pushes or deletion; require the 4 `check` jobs once CI runs.
- [ ] Private vulnerability reporting (Settings, Code security), and a `v*` tag ruleset.
- [ ] Social preview image from `assets/banner-dark.svg`.

## v0.1 follow-ups

- [ ] Run on the owner's other repositories (Lawnovus, SwapSmart, Akyedie) and record each false lead as a fixture.
      SchoolMGT (PGFSC, private) was audited: parity holds on 111 runs, and its 4 never-started runs are reported.
- [ ] Dogfood gate: once there is enough history and the markdown reporter exists, make the self-audit fail CI on
      `--fail-on fail` instead of only writing the summary.
- [ ] A terminal GIF fallback for clients that do not animate SVG (the npm website).

## v0.2

- [ ] Setup classifier that also knows `npm ci`, `pnpm install`, `yarn install`, `bun install`, `composer install`
      (`^install` misses `Run npm ci`). A deliberate break from `ci_audit.py` parity: document it, keep the parity
      test on the old classifier behind an option.
- [ ] Run-data rules: the same install or compile step repeated across jobs (needs the workflow matrix to avoid
      false leads), one long job everything waits on (`needs` chains), tests running serially on 2-vCPU runners.
- [ ] Workflow YAML rules (add the `yaml` dependency): no `concurrency` with `cancel-in-progress` on pull request
      workflows, no dependency cache, `fetch-depth: 0` where not needed.
- [ ] Honesty flags as FAIL: `continue-on-error`, retry actions or loops, `timeout-minutes` far above observed p95.
- [ ] `cipulse compare --before <date|sha> --after <date|sha>`.
- [ ] Markdown reporter (reuse prodready's `escape()` and `code()`: names are attacker-controllable) and HTML
      reporter (prodready's shell and CSP).

## v0.3 and later

- [ ] GitHub Action: scheduled run, job summary, one issue opened or updated when p95 drifts 50% past budget.
- [ ] v1.0: GitLab CI behind the same rule API.

## Engineering floor notes

- Error tracking, health checks and uptime monitoring do not apply: cipulse is a CLI with no server, and it is
  deliberately telemetry-free. Crashes surface as exit code 2 with a scrubbed message and as bug reports.
- Staging does not apply for the same reason; tests run fully offline against fixtures.
