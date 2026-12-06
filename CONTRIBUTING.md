# Contributing to cipulse

Thank you for helping! Most changes are **one rule and one test**, and every test runs offline against recorded
fixtures, so you need no token to work on cipulse.

## Set up in two minutes

```bash
git clone https://github.com/techvaness/CiPulse.git
cd CiPulse
npm ci
npm run check      # lint, typecheck and the full test suite (offline)
npm run build
node dist/cli.js techvaness/CiPulse --workflow ci.yml   # needs a token: GITHUB_TOKEN, GH_TOKEN or gh auth login
```

You need Node 20 or newer.

## Where things live

| Path               | What's there                                                                                                     |
| :----------------- | :--------------------------------------------------------------------------------------------------------------- |
| `src/github.ts`    | The API client: token header, api.github.com only, pagination, concurrency 8, rate limits, ETag cache.           |
| `src/collect.ts`   | Runs, then the jobs of each run attempt, normalised into `Run` and `Job`.                                        |
| `src/split.ts`     | Waiting, setup, running and teardown for one job. A port of `split_job` in `ci_audit.py`, plus install commands. |
| `src/stats.ts`     | Percentiles (a port of `pct`), grouping and the cost estimate.                                                   |
| `src/tables.ts`    | The per trigger, per job and per step tables every report shows.                                                 |
| `src/audit.ts`     | Builds the report from runs, and the exit code.                                                                  |
| `src/workflows.ts` | Reads `.github/workflows` (checkout or contents API) and ties YAML jobs to run job names.                        |
| `src/compare.ts`   | `cipulse compare`: resolves dates and commits, and the before and after rows.                                    |
| `src/rules/`       | The findings. **Most contributions go here.**                                                                    |
| `src/reporters/`   | Terminal, JSON, markdown and HTML output. Names are attacker-controlled: escape them.                            |
| `test/fixtures/`   | Recorded API answers from public repositories, plus `*.python.json`: what `ci_audit.py` says.                    |
| `test/helpers.ts`  | `serveFixture()` (an offline api.github.com, with contents and commits) and `makeFixture()`.                     |
| `scripts/`         | The fixture recorder and the generators for the SVGs in `assets/`.                                               |

## Adding a rule

1. Write it in `src/rules/<group>.ts` and add it to that file's list. A rule gets the runs and the tables already
   computed (`AuditContext`) and returns findings.
2. Write tests in `test/rules.test.ts` (or `test/workflows.test.ts` for a rule that reads the YAML) with `makeFixture()`: the problem case, the passing case, and the case where
   the rule should stay silent.
3. Run `npm run check`, then open a pull request.

### Rule checklist

- **Id** is `group/kebab-name` and never changes once released.
- **Never suggest checking less.** No retries, no skipped or quarantined tests, no wider timeouts, no
  `continue-on-error`, no fewer required checks. Speed comes from removing waste. This is the project's one hard rule.
- **Evidence** carries the numbers behind the finding (p50, p95, how many runs), so a reader can check it.
- Every WARN and FAIL has a **`fix`**: one actionable sentence.
- **Budgets:** PASS within budget, WARN over it, FAIL when 50% over.
- **Return `[]` when there is nothing to measure.** No data is not the same as passing.
- **Prefer missing a problem to crying wolf.** A false finding costs more trust than a missed one.

## Parity with ci_audit.py

cipulse started as a port of the `ci_audit.py` script from the fast-honest-ci method. `test/parity.test.ts` checks
that its percentiles agree with the script's to within 1 second on the same data. If a change moves the numbers on
purpose (for example, a better setup classifier), say so in the pull request and regenerate the `*.python.json`
expectations only for the cases the script still matches.

## Recording a fixture

```bash
npm run build
node scripts/record-fixture.mjs owner/repo ci.yml 50 test/fixtures/name.json
```

It keeps only the fields cipulse reads. **Record public repositories only.** For a private repository, add
`--anonymise` and keep the file outside the repository (point `CIPULSE_PARITY` at it to run the parity test locally).

For GitLab, record a public project anonymously (no token, so no job logs; user names and runner addresses are
dropped):

```bash
node scripts/record-gitlab-fixture.mjs group/project 30 test/fixtures/gitlab-name.json [host]
```

`test/gitlab.test.ts` serves it through an offline GitLab API (`serveGitlab`), with synthetic job logs where a test
needs the setup split.

## Style

- Prettier and ESLint are enforced by `npm run check`. Run `npm run format` to fix formatting.
- Messages are short, plain English sentences ending with a period.
- No em dashes or en dashes in code, messages or docs (use a comma, a colon or parentheses).
- If the terminal output changes, run `npm run assets` so the README demo matches.

## Releases

One version number covers the npm package and the GitHub Action.

1. Bump `version` in `package.json`, run `npm install --package-lock-only`, `npm run build` (it regenerates the
   action's bundle in `action/index.js`) and `npm run assets`, then commit and push to `main`.
2. Publish the release on GitHub: open `action.yml`, click **Draft a release**, tick **Publish this Action to the
   GitHub Marketplace**, choose the categories, and use the tag `vX.Y.Z`. The tag starts the release workflow: it
   runs the full check, confirms the committed bundle matches the source, publishes to npm with provenance (or
   skips when that version is already there), and leaves the existing GitHub release alone.
3. Move the major tag so `uses: techvaness/CiPulse@v0` picks up the new version:
   `git tag -f v0 vX.Y.Z && git push -f origin v0`.

The action's code is `src/action.ts`. It runs from `action/index.js`, a bundle with every dependency inside, so
there is no `npm install` at run time. Never edit the bundle by hand: CI fails when it does not match `src/`.

## Conduct

Be kind. This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
