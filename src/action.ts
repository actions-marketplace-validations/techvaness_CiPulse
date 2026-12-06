import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildReport, exitCode, measurable, VERSION, type FailOn } from './audit.js';
import { checkWorkflow, defaultExec, parseRepo, UsageError, type Exec } from './auth.js';
import { collect } from './collect.js';
import { createClient, GitHubError, redact, type Client, type FetchLike } from './github.js';
import { html } from './reporters/html.js';
import { json } from './reporters/json.js';
import { markdown } from './reporters/markdown.js';
import { BUDGETS } from './rules/budgets.js';
import { dur, pct } from './stats.js';
import { PR_EVENTS } from './tables.js';
import { printable } from './text.js';
import type { Finding, Report } from './types.js';
import { loadWorkflows } from './workflows.js';

/** When the action keeps one issue open: p95 drift past the budget (the default), any FAIL, or never. */
export type IssueOn = 'drift' | 'fail' | 'never';

export interface ActionDeps {
  env?: NodeJS.ProcessEnv;
  fetch?: FetchLike;
  exec?: Exec;
  sleep?: (ms: number) => Promise<void>;
  /** Workflow commands and log lines. */
  stdout?: (s: string) => void;
}

/** An issue body may hold 65,536 characters; the report is cut well before that. */
const MAX_BODY = 60_000;
/** The GitHub job summary takes up to 1 MiB per step. */
const MAX_SUMMARY = 900_000;

/** Escapes text for the data part of a workflow command (`::error::text`). */
export function commandData(s: string): string {
  return s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

/** Escapes text for a property of a workflow command (`::error title=text::`). */
function commandProperty(s: string): string {
  return commandData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

function input(env: NodeJS.ProcessEnv, name: string): string {
  return (env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`] ?? '').trim();
}

function choice<T extends string>(env: NodeJS.ProcessEnv, name: string, allowed: readonly T[], fallback: T): T {
  const v = input(env, name).toLowerCase();
  if (!v) return fallback;
  if (!(allowed as readonly string[]).includes(v)) {
    throw new UsageError(`Input ${name} must be one of ${allowed.join(', ')}; got ${JSON.stringify(v)}.`);
  }
  return v as T;
}

function bool(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const v = input(env, name).toLowerCase();
  if (!v) return fallback;
  if (v === 'true') return true;
  if (v === 'false') return false;
  throw new UsageError(`Input ${name} must be true or false; got ${JSON.stringify(v)}.`);
}

/** The one marker that ties a workflow's issue to the action, so it updates the same issue every time. */
export function issueMarker(workflow: string | undefined): string {
  return `<!-- cipulse:issue ${(workflow ?? 'all').replace(/[^\w.-]/g, '_')} -->`;
}

/** Why an issue should be open now, or null when the CI is back within its budget. */
export function issueReason(r: Report, on: IssueOn): string | null {
  if (on === 'never' || !r.window.measured) return null;
  const fails = r.findings.filter((f) => f.status === 'FAIL');
  if (on === 'fail')
    return fails.length ? `${fails.length} failing ${fails.length === 1 ? 'finding' : 'findings'}` : null;
  const p95 = r.findings.find((f) => f.id === 'budget/pr-p95' && f.status === 'FAIL');
  const value = prValue(r, 'p95');
  return p95 && value !== null ? `pull request p95 is ${dur(value)}, over 1.5x the ${dur(BUDGETS.prP95)} budget` : null;
}

/** The pull request result time at p50 or p95, measured exactly as the budget rules measure it. */
export function prValue(r: Report, which: 'p50' | 'p95'): number | null {
  const runs = measurable(r.runs);
  const pr = runs.filter((x) => PR_EVENTS.has(x.event));
  return pct(
    (pr.length ? pr : runs).map((x) => x.wall),
    which === 'p50' ? 50 : 95,
  );
}

interface Issue {
  number: number;
  body?: string | null;
  pull_request?: unknown;
  html_url?: string;
}

async function findIssue(client: Client, repo: string, marker: string): Promise<Issue | null> {
  for (let page = 1; page <= 5; page++) {
    const list = await client.get<Issue[]>(`repos/${repo}/issues?state=open&per_page=100&page=${page}`);
    const hit = list.find((i) => !i.pull_request && (i.body ?? '').includes(marker));
    if (hit) return hit;
    if (list.length < 100) break;
  }
  return null;
}

/** What has to be true for the issue to close itself. */
function closesWhen(on: IssueOn): string {
  return on === 'drift'
    ? `the pull request p95 is no longer more than 50% over its ${dur(BUDGETS.prP95)} budget`
    : 'no finding fails';
}

/** The comment the action leaves when it closes its issue. */
export function closingNote(r: Report, on: IssueOn, runUrl: string | null): string {
  const p95 = prValue(r, 'p95');
  const now =
    on === 'drift' && p95 !== null
      ? `The pull request p95 is down to ${dur(p95)}, no longer more than 50% over its ${dur(BUDGETS.prP95)} budget.`
      : 'No finding fails any more.';
  return `${now} Closed by the cipulse action${runUrl ? ` ([run](${runUrl}))` : ''}.`;
}

function issueBody(r: Report, marker: string, reason: string, on: IssueOn, runUrl: string | null): string {
  const head = [
    marker,
    `**cipulse found that ${reason}.** This issue is kept up to date by the cipulse action${runUrl ? ` ([latest run](${runUrl}))` : ''} and closes itself once ${closesWhen(on)}.`,
    '',
    'Fix the biggest bucket first, one small pull request per change, and show the before and after numbers with `npx cipulse compare`. Never by checking less: no retries, no skipped tests, no `continue-on-error`.',
    '',
  ].join('\n');
  let report = markdown(r);
  if (head.length + report.length > MAX_BODY) {
    report = `${report.slice(0, MAX_BODY - head.length - 80)}\n\n_The report was cut to fit an issue. The job summary has all of it._`;
  }
  return `${head}\n${report}`;
}

/** Opens, updates or closes the action's one issue. Resolves to the issue number it touched. */
async function syncIssue(
  client: Client,
  repo: string,
  r: Report,
  workflow: string | undefined,
  on: IssueOn,
  runUrl: string | null,
  log: (s: string) => void,
): Promise<number | null> {
  if (on === 'never' || !r.window.measured) return null;
  const marker = issueMarker(workflow);
  const reason = issueReason(r, on);
  const existing = await findIssue(client, repo, marker);
  const what = workflow ? ` (${workflow})` : '';
  if (reason) {
    const title = on === 'drift' ? `CI is slow${what}: ${reason}` : `CI audit${what}: ${reason}`;
    const body = issueBody(r, marker, reason, on, runUrl);
    if (existing) {
      await client.send('PATCH', `repos/${repo}/issues/${existing.number}`, { title, body });
      log(`cipulse: updated issue #${existing.number}\n`);
      return existing.number;
    }
    const made = await client.send<Issue>('POST', `repos/${repo}/issues`, { title, body });
    log(`cipulse: opened issue #${made.number}\n`);
    return made.number;
  }
  if (existing) {
    await client.send('POST', `repos/${repo}/issues/${existing.number}/comments`, {
      body: closingNote(r, on, runUrl),
    });
    await client.send('PATCH', `repos/${repo}/issues/${existing.number}`, {
      state: 'closed',
      state_reason: 'completed',
    });
    log(`cipulse: closed issue #${existing.number}: ${closesWhen(on)}\n`);
    return existing.number;
  }
  return null;
}

function annotate(f: Finding): string {
  const level = f.status === 'FAIL' ? 'error' : 'warning';
  return `::${level} title=${commandProperty(`cipulse ${f.id}`)}::${commandData(printable(f.message))}\n`;
}

/**
 * The GitHub Action: audits the repository's runs, writes the markdown report to the job summary, sets outputs,
 * annotates FAIL and WARN findings, and keeps one issue open while CI is over budget. Resolves to the process exit
 * code: 0, or 1 when a finding is at or above `fail-on` or the audit could not run.
 */
export async function runAction(deps: ActionDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const log = deps.stdout ?? ((s: string) => process.stdout.write(s));
  const exec = deps.exec ?? defaultExec;
  const token = input(env, 'token') || env.GITHUB_TOKEN || '';
  try {
    if (!token) throw new UsageError('No token: pass `token: ${{ github.token }}` (the default) or a token secret.');
    const repoInput = input(env, 'repo') || env.GITHUB_REPOSITORY || '';
    const repo = parseRepo(repoInput);
    if (!repo) throw new UsageError(`Input repo must be owner/repo; got ${JSON.stringify(repoInput)}.`);
    const workflow = checkWorkflow(input(env, 'workflow') || undefined);
    const runsIn = input(env, 'runs') || '150';
    const runs = Number(runsIn);
    if (!Number.isInteger(runs) || runs < 1 || runs > 5000) {
      throw new UsageError(`Input runs must be a whole number from 1 to 5000; got ${JSON.stringify(runsIn)}.`);
    }
    const failOn = choice<FailOn>(env, 'fail-on', ['fail', 'warn', 'never'], 'never');
    const issueOn = choice<IssueOn>(env, 'issue', ['drift', 'fail', 'never'], 'drift');
    const summary = bool(env, 'summary', true);
    const readWorkflows = bool(env, 'workflow-rules', true);

    log(`cipulse ${VERSION}: auditing the last ${runs} completed runs of ${repo}${workflow ? ` ${workflow}` : ''}\n`);
    const client = createClient({
      token,
      fetch: deps.fetch,
      cacheDir: null,
      sleep: deps.sleep,
      userAgent: `cipulse-action/${VERSION}`,
    });
    const got = await collect(client, { repo, workflow, runs });
    if (!got.runs.length) throw new UsageError(`No completed runs found for ${repo}${workflow ? ` ${workflow}` : ''}.`);
    const cwd = env.GITHUB_WORKSPACE || process.cwd();
    const workflows = readWorkflows ? await loadWorkflows(client, repo, workflow, got.runs, cwd, exec) : null;
    const r = buildReport({ repo, workflow: workflow ?? null, runs: got.runs, publicRepo: got.publicRepo, workflows });

    const md = markdown(r);
    if (summary && env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        env.GITHUB_STEP_SUMMARY,
        `${md.length > MAX_SUMMARY ? `${md.slice(0, MAX_SUMMARY)}\n\n_Cut to fit the job summary._` : md}\n`,
      );
    }
    const dir = env.RUNNER_TEMP || cwd;
    const jsonPath = path.join(dir, 'cipulse-report.json');
    const htmlPath = path.join(dir, 'cipulse-report.html');
    writeFileSync(jsonPath, `${json(r)}\n`);
    writeFileSync(htmlPath, `${html(r)}\n`);

    for (const f of r.findings) if (f.status !== 'PASS') log(annotate(f));

    const runUrl =
      env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
        ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
        : null;
    let issue: number | null = null;
    try {
      issue = await syncIssue(client, repo, r, workflow, issueOn, runUrl, log);
    } catch (e) {
      if (!(e instanceof GitHubError)) throw e;
      // The audit itself worked: a missing `issues: write` (or a read-only fork token) is a warning, not a failure.
      log(
        `::warning title=cipulse issue::${commandData(`Could not open or update the issue: ${redact(e.message, token)} Give the job \`permissions: issues: write\`, or set \`issue: never\`.`)}\n`,
      );
    }

    const count = (s: string) => r.findings.filter((f) => f.status === s).length;
    const outputs: Record<string, string> = {
      fails: String(count('FAIL')),
      warns: String(count('WARN')),
      'pr-p50': String(prValue(r, 'p50') ?? ''),
      'pr-p95': String(prValue(r, 'p95') ?? ''),
      'report-json': jsonPath,
      'report-html': htmlPath,
      issue: issue === null ? '' : String(issue),
    };
    if (env.GITHUB_OUTPUT) {
      appendFileSync(
        env.GITHUB_OUTPUT,
        Object.entries(outputs)
          .map(([k, v]) => `${k}=${v.replace(/[\r\n]/g, ' ')}\n`)
          .join(''),
      );
    }
    log(`cipulse: ${outputs.fails} failed, ${outputs.warns} warnings. The report is in the job summary.\n`);
    return exitCode(r, failOn) === 0 ? 0 : 1;
  } catch (e) {
    const msg =
      e instanceof UsageError || e instanceof GitHubError
        ? e.message
        : `unexpected error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`;
    log(`::error title=cipulse::${commandData(redact(msg, token))}\n`);
    return 1;
  }
}
