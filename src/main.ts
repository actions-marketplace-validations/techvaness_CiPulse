import { writeFileSync } from 'node:fs';
import { Command, InvalidArgumentError, Option } from 'commander';
import { buildReport, exitCode, VERSION, type FailOn } from './audit.js';
import { checkWorkflow, defaultExec, findToken, parseRepo, resolveRepo, UsageError, type Exec } from './auth.js';
import { collect } from './collect.js';
import { compareReports, resolvePoint, windows, type Comparison } from './compare.js';
import { createClient, GitHubError, redact, type Client, type FetchLike } from './github.js';
import { compareHtml, html } from './reporters/html.js';
import { json } from './reporters/json.js';
import { compareMarkdown, markdown } from './reporters/markdown.js';
import { pretty, prettyCompare } from './reporters/pretty.js';
import { builtinRules } from './rules/index.js';
import type { Report, Run } from './types.js';
import { loadLocal, loadRemote, type Workflows } from './workflows.js';

type Format = 'pretty' | 'json' | 'markdown' | 'html';

interface CommonFlags {
  workflow?: string;
  runs: number;
  format: Format;
  json?: boolean;
  markdown?: boolean;
  html?: boolean;
  output?: string;
  failOn: FailOn;
  verbose?: boolean;
  cache: boolean;
  workflows: boolean;
  ciAuditBuckets?: boolean;
}

interface AuditFlags extends CommonFlags {
  listRules?: boolean;
}

interface CompareFlags extends CommonFlags {
  before?: string;
  after?: string;
}

/** Hooks for tests: an offline fetch, a fixed environment and captured output. */
export interface CliDeps {
  fetch?: FetchLike;
  env?: NodeJS.ProcessEnv;
  exec?: Exec;
  cwd?: string;
  stdout?: (s: string) => void;
  stderr?: (s: string) => void;
  cacheDir?: string | null;
  sleep?: (ms: number) => Promise<void>;
}

function positiveInt(v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 5000) throw new InvalidArgumentError('a whole number from 1 to 5000');
  return n;
}

function formatOf(o: CommonFlags): Format {
  if (o.json) return 'json';
  if (o.markdown) return 'markdown';
  if (o.html) return 'html';
  return o.format;
}

/**
 * The workflow files the YAML rules read. A local checkout of the same repository wins (so a change can be checked
 * before it is pushed); otherwise they come through the API at the commit the newest run tested. Never fatal.
 */
async function loadWorkflows(
  client: Client,
  repo: string,
  workflow: string | undefined,
  runs: Run[],
  cwd: string,
  exec: Exec,
): Promise<Workflows | null> {
  const only = workflow && /\.ya?ml$/.test(workflow) ? workflow : undefined;
  const origin = parseRepo(exec('git', ['-c', 'core.fsmonitor=false', 'remote', 'get-url', 'origin'], cwd) || '');
  let found: Workflows | null = null;
  if (origin && origin.toLowerCase() === repo.toLowerCase()) {
    const top = exec('git', ['-c', 'core.fsmonitor=false', 'rev-parse', '--show-toplevel'], cwd) || cwd;
    const local = loadLocal(top, only);
    if (local?.files.length) found = local;
  }
  const newest = runs.find((r) => r.jobs.length)?.headSha ?? runs[0]?.headSha;
  if (!found && newest) {
    try {
      found = await loadRemote(client, repo, newest, only);
    } catch (e) {
      if (!(e instanceof GitHubError)) throw e;
      return null;
    }
  }
  if (found && workflow && !only) {
    // A numeric workflow id: keep the file its runs came from.
    const paths = new Set(runs.map((r) => r.workflowPath).filter(Boolean));
    found = { ...found, files: found.files.filter((f) => paths.has(f.path)) };
  }
  return found;
}

function addCommon(cmd: Command): Command {
  return cmd
    .option('-w, --workflow <file>', 'workflow file name or id, for example ci.yml (default: every workflow)')
    .option('-n, --runs <n>', 'how many completed runs to read (per window for compare)', positiveInt)
    .addOption(
      new Option('-f, --format <format>', 'output format')
        .choices(['pretty', 'json', 'markdown', 'html'])
        .default('pretty'),
    )
    .option('--json', 'shorthand for --format json')
    .option('--markdown', 'shorthand for --format markdown (pull request comments, job summaries)')
    .option('--html', 'shorthand for --format html (a self-contained page)')
    .option('-o, --output <file>', 'write the report to a file instead of the terminal')
    .addOption(
      new Option('--fail-on <level>', 'exit with 1 when a finding is at or above this level')
        .choices(['fail', 'warn', 'never'])
        .default('fail'),
    )
    .option('-v, --verbose', 'show passing findings too')
    .option('--no-cache', 'do not read or write the ETag cache in ~/.cache/cipulse')
    .option('--no-workflows', 'do not read workflow files (skips the YAML and honesty rules)')
    .option('--ci-audit-buckets', "sort steps exactly like ci_audit.py (does not count 'Run npm ci' as setup)");
}

/** Runs the CLI and resolves to its exit code: 0 clean, 1 a finding at or above --fail-on, 2 usage or auth error. */
export async function main(argv: string[], deps: CliDeps = {}): Promise<number> {
  const stdout = deps.stdout ?? ((s: string) => process.stdout.write(s));
  const stderr = deps.stderr ?? ((s: string) => process.stderr.write(s));
  const exec = deps.exec ?? defaultExec;
  const cwd = deps.cwd ?? process.cwd();
  let token: string | undefined;
  let code = 0;

  function emit(text: string, format: Format, what: string, output?: string): void {
    if (output) {
      writeFileSync(output, `${text}\n`);
      stdout(`cipulse: ${format} ${what} written to ${output}\n`);
    } else {
      stdout(`${text}\n`);
    }
  }

  function client(opts: CommonFlags): Client {
    token = findToken(deps.env ?? process.env, exec);
    return createClient({ token, fetch: deps.fetch, cacheDir: opts.cache ? deps.cacheDir : null, sleep: deps.sleep });
  }

  async function report(
    c: Client,
    repo: string,
    workflow: string | undefined,
    opts: CommonFlags,
    created?: string,
  ): Promise<Report> {
    const classifier = opts.ciAuditBuckets ? 'ci_audit' : 'cipulse';
    const runs = opts.runs ?? (created ? 50 : 150);
    const got = await collect(c, { repo, workflow, runs, classifier, created });
    const wfs = opts.workflows && got.runs.length ? await loadWorkflows(c, repo, workflow, got.runs, cwd, exec) : null;
    return buildReport({
      repo,
      workflow: workflow ?? null,
      runs: got.runs,
      publicRepo: got.publicRepo,
      workflows: wfs,
    });
  }

  const program = new Command()
    .name('cipulse')
    .description('An honest CI speed audit for GitHub Actions.')
    .version(VERSION)
    .exitOverride()
    .configureOutput({ writeOut: stdout, writeErr: stderr });

  addCommon(
    program
      .command('audit [repo]', { isDefault: true })
      .description(
        'audit the last runs of a repository (the default command); repo is owner/repo or the origin remote',
      ),
  )
    .option('--list-rules', 'list every rule and exit')
    .exitOverride()
    .configureOutput({ writeOut: stdout, writeErr: stderr })
    .action(async (repoArg: string | undefined, opts: AuditFlags) => {
      if (opts.listRules) {
        for (const r of builtinRules) stdout(`${r.id.padEnd(28)} ${r.title}\n`);
        return;
      }
      const repo = resolveRepo(repoArg, cwd, exec);
      const workflow = checkWorkflow(opts.workflow);
      const c = client(opts);
      const r = await report(c, repo, workflow, opts);
      if (!r.window.runs) throw new UsageError(`No completed runs found for ${repo}${workflow ? ` ${workflow}` : ''}.`);
      const format = formatOf(opts);
      const text =
        format === 'json'
          ? json(r)
          : format === 'markdown'
            ? markdown(r)
            : format === 'html'
              ? html(r)
              : pretty(r, opts.verbose);
      emit(text, format, `report for ${repo}`, opts.output);
      code = exitCode(r, opts.failOn);
    });

  addCommon(
    program
      .command('compare [repo]')
      .description('before and after numbers for a speed-up: the runs before one point against the runs from another'),
  )
    .option('--before <date|sha>', 'the before window ends here (a date like 2026-11-15, or a commit)')
    .option('--after <date|sha>', 'the after window starts here (default: where --before ends)')
    .exitOverride()
    .configureOutput({ writeOut: stdout, writeErr: stderr })
    .action(async (repoArg: string | undefined, opts: CompareFlags) => {
      const repo = resolveRepo(repoArg, cwd, exec);
      const workflow = checkWorkflow(opts.workflow);
      if (!opts.before && !opts.after) throw new UsageError('compare needs --before, --after, or both.');
      const c = client(opts);
      const points = {
        before: opts.before ? await resolvePoint(c, repo, opts.before) : undefined,
        after: opts.after ? await resolvePoint(c, repo, opts.after) : undefined,
      };
      const win = windows(points.before, points.after);
      const [before, after] = await Promise.all([
        report(c, repo, workflow, opts, win.before),
        report(c, repo, workflow, opts, win.after),
      ]);
      if (!before.window.runs)
        throw new UsageError(`No completed runs before ${(points.before ?? points.after)!.input}.`);
      if (!after.window.runs)
        throw new UsageError(`No completed runs from ${(points.after ?? points.before)!.input} on.`);
      const cmp: Comparison = compareReports({ repo, workflow: workflow ?? null, points, before, after });
      const format = formatOf(opts);
      const text =
        format === 'json'
          ? json(cmp)
          : format === 'markdown'
            ? compareMarkdown(cmp)
            : format === 'html'
              ? compareHtml(cmp)
              : prettyCompare(cmp);
      emit(text, format, `comparison for ${repo}`, opts.output);
      code = exitCode(after, opts.failOn);
    });

  try {
    await program.parseAsync(argv, { from: 'user' });
    return code;
  } catch (e) {
    const err = e as { code?: string; exitCode?: number };
    if (typeof err.code === 'string' && err.code.startsWith('commander.')) return err.exitCode === 0 ? 0 : 2;
    if (e instanceof UsageError || e instanceof GitHubError) {
      stderr(`cipulse: ${redact(e.message, token)}\n`);
      return 2;
    }
    const msg = e instanceof Error ? (e.stack ?? e.message) : String(e);
    stderr(`cipulse: unexpected error: ${redact(msg, token)}\n`);
    return 2;
  }
}
