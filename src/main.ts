import { writeFileSync } from 'node:fs';
import { Command, InvalidArgumentError, Option } from 'commander';
import { buildReport, exitCode, VERSION, type FailOn } from './audit.js';
import { checkWorkflow, findToken, resolveRepo, UsageError } from './auth.js';
import { collect } from './collect.js';
import { createClient, GitHubError, redact, type FetchLike } from './github.js';
import { json } from './reporters/json.js';
import { pretty } from './reporters/pretty.js';
import { builtinRules } from './rules/index.js';

interface AuditFlags {
  workflow?: string;
  runs: number;
  format: string;
  json?: boolean;
  output?: string;
  failOn: FailOn;
  verbose?: boolean;
  cache: boolean;
  listRules?: boolean;
}

/** Hooks for tests: an offline fetch, a fixed environment and captured output. */
export interface CliDeps {
  fetch?: FetchLike;
  env?: NodeJS.ProcessEnv;
  exec?: (cmd: string, args: string[], cwd?: string) => string;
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

/** Runs the CLI and resolves to its exit code: 0 clean, 1 a finding at or above --fail-on, 2 usage or auth error. */
export async function main(argv: string[], deps: CliDeps = {}): Promise<number> {
  const stdout = deps.stdout ?? ((s: string) => process.stdout.write(s));
  const stderr = deps.stderr ?? ((s: string) => process.stderr.write(s));
  let token: string | undefined;
  let code = 0;

  const program = new Command()
    .name('cipulse')
    .description('An honest CI speed audit for GitHub Actions.')
    .version(VERSION)
    .exitOverride()
    .configureOutput({ writeOut: stdout, writeErr: stderr });

  program
    .command('audit [repo]', { isDefault: true })
    .description('audit the last runs of a repository (the default command); repo is owner/repo or the origin remote')
    .option('-w, --workflow <file>', 'workflow file name or id, for example ci.yml (default: every workflow)')
    .option('-n, --runs <n>', 'how many completed runs to read', positiveInt, 150)
    .addOption(new Option('-f, --format <format>', 'output format').choices(['pretty', 'json']).default('pretty'))
    .option('--json', 'shorthand for --format json')
    .option('-o, --output <file>', 'write the report to a file instead of the terminal')
    .addOption(
      new Option('--fail-on <level>', 'exit with 1 when a finding is at or above this level')
        .choices(['fail', 'warn', 'never'])
        .default('fail'),
    )
    .option('-v, --verbose', 'show passing findings too')
    .option('--no-cache', 'do not read or write the ETag cache in ~/.cache/cipulse')
    .option('--list-rules', 'list every rule and exit')
    .exitOverride()
    .configureOutput({ writeOut: stdout, writeErr: stderr })
    .action(async (repoArg: string | undefined, opts: AuditFlags) => {
      if (opts.listRules) {
        for (const r of builtinRules) stdout(`${r.id.padEnd(24)} ${r.title}\n`);
        return;
      }
      const repo = resolveRepo(repoArg, deps.cwd ?? process.cwd(), deps.exec);
      const workflow = checkWorkflow(opts.workflow);
      token = findToken(deps.env ?? process.env, deps.exec);
      const client = createClient({
        token,
        fetch: deps.fetch,
        cacheDir: opts.cache ? deps.cacheDir : null,
        sleep: deps.sleep,
      });
      const { runs, publicRepo } = await collect(client, { repo, workflow, runs: opts.runs });
      if (!runs.length) throw new UsageError(`No completed runs found for ${repo}${workflow ? ` ${workflow}` : ''}.`);
      const report = buildReport({ repo, workflow: workflow ?? null, runs, publicRepo });
      const format = opts.json ? 'json' : opts.format;
      const text = format === 'json' ? json(report) : pretty(report, opts.verbose);
      if (opts.output) {
        writeFileSync(opts.output, `${text}\n`);
        stdout(`cipulse: ${format} report for ${repo} written to ${opts.output}\n`);
      } else {
        stdout(`${text}\n`);
      }
      code = exitCode(report, opts.failOn);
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
