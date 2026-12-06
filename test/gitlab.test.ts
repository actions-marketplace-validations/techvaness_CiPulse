import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildReport } from '../src/audit.js';
import { durationMinutes, gitlabJobPattern, parseGitlabCi } from '../src/gitlab/ci.js';
import { estimateGitlabCost, gitlabRunner } from '../src/gitlab/cost.js';
import { toGitlabJob, toGitlabRun, type GlJob, type GlPipeline } from '../src/gitlab/collect.js';
import { sectionsFromLog } from '../src/gitlab/logs.js';
import { parseGitlab } from '../src/gitlab/project.js';
import type { FetchLike } from '../src/github.js';
import { main } from '../src/main.js';
import { workflowLine } from '../src/reporters/pretty.js';
import type { Finding, Report } from '../src/types.js';
import type { Workflows } from '../src/workflows.js';

const here = path.dirname(fileURLToPath(import.meta.url));

interface GitlabFixture {
  host: string;
  project: string;
  info: { visibility: string; ci_config_path: string | null };
  pipelines: GlPipeline[];
  jobs: Record<string, GlJob[]>;
  ci: string | null;
}

const fdroid = (): GitlabFixture =>
  JSON.parse(readFileSync(path.join(here, 'fixtures', 'gitlab-fdroidserver.json'), 'utf8')) as GitlabFixture;

const GITLAB_TOKEN = 'glpat-testtokentesttokentest01';
const GITHUB_TOKEN = 'ghp_githubtokengithubtokengithub01';

/** An offline GitLab API from a fixture. Job logs need a token, as on gitlab.com. */
function serveGitlab(fx: GitlabFixture, logs: Record<number, string> = {}, commits: Record<string, string> = {}) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const respond = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
    status,
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const u = new URL(url);
    const root = `/api/v4/projects/${encodeURIComponent(fx.project)}`;
    if (u.host !== fx.host || !u.pathname.startsWith('/api/v4/')) return respond(404, { message: '404 Not Found' });
    const p = u.pathname.replace(encodeURIComponent(fx.project).replace(/%2F/g, '%2F'), encodeURIComponent(fx.project));
    if (p === root) return respond(200, fx.info);
    if (p === `${root}/pipelines`) {
      const before = u.searchParams.get('created_before');
      const after = u.searchParams.get('created_after');
      const list = fx.pipelines.filter(
        (x) =>
          (!before || Date.parse(x.created_at) < Date.parse(before)) &&
          (!after || Date.parse(x.created_at) >= Date.parse(after)),
      );
      const per = Number(u.searchParams.get('per_page') ?? 20);
      const page = Number(u.searchParams.get('page') ?? 1);
      const next = new URL(url);
      next.searchParams.set('page', String(page + 1));
      const link: Record<string, string> = page * per < list.length ? { link: `<${next}>; rel="next"` } : {};
      return respond(200, list.slice((page - 1) * per, page * per), link);
    }
    let m: RegExpExecArray | null;
    if ((m = /\/pipelines\/(\d+)\/jobs$/.exec(p))) return respond(200, fx.jobs[m[1]!] ?? []);
    if ((m = /\/jobs\/(\d+)\/trace$/.exec(p))) {
      if (!init.headers['PRIVATE-TOKEN']) return respond(401, { message: '401 Unauthorized' });
      const log = logs[Number(m[1])];
      return log === undefined ? respond(404, { message: '404 Not Found' }) : respond(200, log);
    }
    if (/\/repository\/files\/[^/]+\/raw$/.test(p)) return fx.ci ? respond(200, fx.ci) : respond(404, { message: 'x' });
    if ((m = /\/repository\/commits\/([0-9a-f]+)$/.exec(p))) {
      const hit = Object.entries(commits).find(([sha]) => sha.startsWith(m![1]!));
      return hit
        ? respond(200, { id: hit[0], committed_date: hit[1] })
        : respond(404, { message: '404 Commit Not Found' });
    }
    return respond(404, { message: '404 Not Found' });
  };
  return { fetch, calls };
}

async function run(argv: string[], fetch: FetchLike, env: NodeJS.ProcessEnv = {}) {
  let out = '';
  let err = '';
  const code = await main(argv, {
    fetch,
    env: { GITHUB_TOKEN, ...env },
    exec: () => '',
    cacheDir: null,
    sleep: async () => {},
    stdout: (s) => void (out += s),
    stderr: (s) => void (err += s),
  });
  return { code, out, err };
}

/** A job log as GitLab Runner writes it: ESC[0K markers, a carriage return, and an ISO time on every line. */
function log(sections: [string, number, number][], extra = ''): string {
  const E = '\u001b[0K';
  return sections
    .map(
      ([name, start, end]) =>
        `2026-12-06T10:00:00.000000Z 00O ${E}section_start:${start}:${name}\r${E}\u001b[36;1mheader\u001b[0;m\n` +
        `2026-12-06T10:00:01.000000Z 01O working\n${name === 'step_script' ? extra : ''}` +
        `2026-12-06T10:00:02.000000Z 00O ${E}section_end:${end}:${name}\r${E}\n`,
    )
    .join('');
}

const T = 1733479200;
const STANDARD = log(
  [
    ['prepare_executor', T, T + 12],
    ['prepare_script', T + 12, T + 14],
    ['get_sources', T + 14, T + 20],
    ['restore_cache', T + 20, T + 25],
    ['step_script', T + 25, T + 85],
    ['archive_cache', T + 85, T + 88],
    ['cleanup_file_variables', T + 88, T + 89],
  ],
  // A job's own collapsible section inside the script is not a runner phase.
  `2026-12-06T10:00:01.500000Z 00O \u001b[0Ksection_start:${T + 30}:my_tests\r\u001b[0Ktests\n2026-12-06T10:00:01.600000Z 00O \u001b[0Ksection_end:${T + 80}:my_tests\r\u001b[0K\n`,
);

describe('GitLab targets', () => {
  it.each([
    ['gitlab:fdroid/fdroidserver', { host: 'gitlab.com', project: 'fdroid/fdroidserver' }],
    ['https://gitlab.com/gitlab-org/cli', { host: 'gitlab.com', project: 'gitlab-org/cli' }],
    ['https://gitlab.com/a/b/c/-/pipelines', { host: 'gitlab.com', project: 'a/b/c' }],
    ['git@gitlab.example.org:team/app.git', { host: 'gitlab.example.org', project: 'team/app' }],
    ['https://git.example.org/team/app.git', { host: 'git.example.org', project: 'team/app' }],
  ])('%s', (input, want) => {
    expect(parseGitlab(input)).toEqual(want);
  });
  it.each([
    'owner/repo',
    'https://github.com/o/r',
    'git@github.com:o/r.git',
    'http://gitlab.com/a/b',
    'gitlab:../x',
    'gitlab:one',
  ])('refuses %s', (input) => {
    expect(parseGitlab(input)).toBeNull();
  });
});

describe('job log sections', () => {
  it('splits a job into the runner phases, ignoring the job’s own sections', () => {
    const steps = sectionsFromLog(STANDARD)!;
    expect(steps.map((s) => [s.name, s.duration, s.bucket])).toEqual([
      ['prepare_executor', 12, 'setup'],
      ['prepare_script', 2, 'setup'],
      ['get_sources', 6, 'setup'],
      ['restore_cache', 5, 'setup'],
      ['step_script', 60, 'running'],
      ['archive_cache', 3, 'teardown'],
      ['cleanup_file_variables', 1, 'teardown'],
    ]);
  });
  it('returns null for a log without runner sections, so the split stays unknown', () => {
    expect(sectionsFromLog('plain output\n')).toBeNull();
    expect(sectionsFromLog('')).toBeNull();
  });
});

describe('pipelines as runs', () => {
  const pipeline: GlPipeline = {
    id: 1,
    status: 'success',
    source: 'merge_request_event',
    ref: 'refs/merge-requests/1/head',
    sha: 'a'.repeat(40),
    created_at: '2026-12-06T10:00:00Z',
  };
  const job = (id: number, status: string, start: number, end: number, extra: Partial<GlJob> = {}): GlJob => ({
    id,
    name: 'test',
    status,
    created_at: '2026-12-06T10:00:00Z',
    started_at: new Date(Date.parse('2026-12-06T10:00:00Z') + start * 1000).toISOString(),
    finished_at: new Date(Date.parse('2026-12-06T10:00:00Z') + end * 1000).toISOString(),
    duration: end - start,
    queued_duration: 3,
    tag_list: [],
    runner: { is_shared: true, runner_type: 'instance_type' },
    ...extra,
  });

  it('counts a job retried to green as a rerun that turned green', () => {
    const r = toGitlabRun('gitlab.com', pipeline, [job(10, 'failed', 5, 40), job(11, 'success', 60, 100)], new Map());
    expect(r).toMatchObject({ attempt: 2, previousAttemptConclusion: 'failure', conclusion: 'success', wall: 100 });
    expect(r.jobs.map((j) => j.id)).toEqual([11]);
    const report = buildReport({
      repo: 'g/p',
      workflow: null,
      runs: [r],
      publicRepo: true,
      provider: 'gitlab',
      host: 'gitlab.com',
    });
    expect(report.flakiness.rerunsGreen).toEqual([1]);
  });

  it('takes waiting from queued_duration, not from the pipeline start', () => {
    const j = toGitlabJob('gitlab.com', job(10, 'success', 200, 260, { queued_duration: 4.5 }), null);
    expect(j).toMatchObject({ waiting: 4.5, total: 60, running: 60, stepsKnown: false, steps: [] });
    expect(j.createdAt).toBe('2026-12-06T10:03:15.500Z');
  });

  it('splits a job when its log was read', () => {
    const j = toGitlabJob('gitlab.com', job(10, 'success', 0, 89), STANDARD);
    expect(j).toMatchObject({ setup: 25, teardown: 4, running: 60, stepsKnown: true });
  });

  it('leaves manual and never-started jobs out', () => {
    const r = toGitlabRun(
      'gitlab.com',
      pipeline,
      [job(10, 'success', 0, 30), { ...job(11, 'manual', 0, 0), name: 'deploy', started_at: null, finished_at: null }],
      new Map(),
    );
    expect(r.jobs.map((j) => j.name)).toEqual(['test']);
  });
});

describe('compute minutes', () => {
  it.each([
    [{ runner_type: 'instance_type' }, [], 'gitlab.com', 1],
    [{ runner_type: 'instance_type' }, ['saas-linux-large-amd64'], 'gitlab.com', 3],
    [{ runner_type: 'instance_type' }, ['saas-macos-medium-m1'], 'gitlab.com', 6],
    [{ runner_type: 'project_type' }, ['docker'], 'gitlab.com', 0],
    [{ runner_type: 'instance_type' }, [], 'git.example.org', 0],
    [{ runner_type: 'instance_type' }, ['mystery'], 'gitlab.com', null],
  ])('%j %j on %s uses factor %s', (runner, tags, host, factor) => {
    expect(gitlabRunner(host, runner, tags).factor).toBe(factor);
  });

  it('prices compute minutes at the additional-minute rate', () => {
    const base = toGitlabJob(
      'gitlab.com',
      {
        id: 1,
        name: 'mac',
        status: 'success',
        created_at: '2026-12-06T10:00:00Z',
        started_at: '2026-12-06T10:00:00Z',
        finished_at: '2026-12-06T10:10:00Z',
        duration: 600,
        queued_duration: 1,
        tag_list: ['saas-macos-medium-m1'],
        runner: { is_shared: true, runner_type: 'instance_type' },
      },
      null,
    );
    const c = estimateGitlabCost([base], false, 'gitlab.com');
    expect(c.lines).toEqual([{ runner: 'saas-macos-medium-m1', jobs: 1, minutes: 60, rate: 0.06, usd: 0.6 }]);
    expect(c.note).toContain('$10 per 1,000');
  });
});

describe('.gitlab-ci.yml', () => {
  const ci = (yaml: string, mergeRequests = true) => parseGitlabCi('.gitlab-ci.yml', yaml, { mergeRequests });
  const audit = (yaml: string): Report =>
    buildReport({
      repo: 'gitlab.com/g/p',
      workflow: '.gitlab-ci.yml',
      runs: [],
      publicRepo: false,
      provider: 'gitlab',
      host: 'gitlab.com',
      workflows: { source: 'test', files: [ci(yaml)] } as Workflows,
    });
  const of = (r: Report, id: string): Finding[] => r.findings.filter((f) => f.id === id);

  it('applies extends and default, and skips hidden jobs and globals', () => {
    const w = ci(`
default:
  interruptible: true
  before_script: [npm ci]
variables: { GIT_DEPTH: "0" }
stages: [test]
.node:
  image: node:22
  cache: { key: { files: [package-lock.json] }, paths: [.npm/] }
test:
  extends: .node
  parallel: 2
  script: [npm test]
  timeout: 1h 30m
`);
    expect(w.jobs.map((j) => j.id)).toEqual(['test']);
    expect(w.jobs[0]).toMatchObject({
      cancelInProgress: true,
      cacheDeclared: true,
      fullClone: true,
      timeoutMinutes: 90,
    });
    expect(w.jobs[0]!.steps[0]!.run).toBe('npm ci\nnpm test');
    expect(w.jobs[0]!.matches.test('test 1/2')).toBe(true);
  });

  it('finds allow_failure on a check, but not on a manual job', () => {
    const r = audit(
      'test:\n  script: [npm test]\n  allow_failure: true\ndeploy:\n  script: [./deploy]\n  when: manual\n',
    );
    expect(of(r, 'honesty/continue-on-error').map((f) => [f.status, f.message])).toEqual([
      [
        'FAIL',
        '.gitlab-ci.yml, job test has `allow_failure: true`: the job can fail and the pipeline still goes green.',
      ],
    ]);
  });

  it('fails retry on a check, and lets infrastructure retries through', () => {
    const r = audit(
      'test:\n  script: [npm test]\n  retry: 2\nbuild:\n  script: [npm run build]\n  retry: { max: 2, when: [runner_system_failure, stuck_or_timeout_failure] }\n',
    );
    expect(of(r, 'honesty/retry').map((f) => f.status)).toEqual(['FAIL']);
    expect(of(r, 'honesty/retry')[0]!.message).toContain('job test has `retry: 2`');
  });

  it('warns on a merge request pipeline nothing can cancel, with a GitLab fix', () => {
    const f = of(audit('test:\n  script: [npm test]\n'), 'workflow/cancel-in-progress')[0]!;
    expect(f.status).toBe('WARN');
    expect(f.fix).toContain('interruptible: true');
    expect(
      of(audit('default: { interruptible: true }\ntest:\n  script: [npm test]\n'), 'workflow/cancel-in-progress')[0]!
        .status,
    ).toBe('PASS');
  });

  it('warns on installs without a cache and on a needless full clone', () => {
    const r = audit('variables: { GIT_DEPTH: 0 }\ntest:\n  script: [npm ci, npm test]\n');
    expect(of(r, 'workflow/dependency-cache')[0]!.fix).toContain('key: { files: [package-lock.json] }');
    expect(of(r, 'workflow/full-clone')[0]!.message).toContain('`GIT_DEPTH: 0`');
    expect(
      of(audit('variables: { GIT_DEPTH: 0 }\nrelease:\n  script: [npx semantic-release]\n'), 'workflow/full-clone'),
    ).toEqual([]);
  });

  it('counts includes it does not follow, and never throws', () => {
    expect(ci('include: [{ template: Auto-DevOps.gitlab-ci.yml }]\n').error).toMatch(/come from include/);
    expect(ci('test: [').error).toMatch(/not valid YAML/);
    // An extends cycle ends instead of looping; both jobs get a script through it, so both are jobs.
    expect(ci('a: { extends: b }\nb: { extends: a, script: [x] }\n').jobs.map((j) => j.id)).toEqual(['a', 'b']);
  });

  it('says how many includes it did not follow', () => {
    const r = audit(
      'include: [{ local: ci/lint.yml }, { template: Security/SAST.gitlab-ci.yml }]\ntest:\n  script: [npm test]\n',
    );
    expect(workflowLine(r)).toBe('1 CI file read from test, 2 includes not followed');
  });

  it.each([
    ['3h 30m', 210],
    ['90 minutes', 90],
    ['1 hour', 60],
    ['3600 seconds', 60],
    ['nonsense', undefined],
  ])('reads timeout %s', (v, want) => {
    expect(durationMinutes(v)).toBe(want);
  });

  it('matches parallel and matrix job names', () => {
    const p = gitlabJobPattern('test', true);
    expect(['test', 'test 1/3', 'test: [ruby, 3.3]'].every((n) => p.test(n))).toBe(true);
    expect(p.test('test-other')).toBe(false);
  });

  it('reads the recorded fdroidserver CI file without errors', () => {
    const w = ci(fdroid().ci!);
    expect(w.error).toBeUndefined();
    expect(w.jobs.length).toBeGreaterThan(10);
  });
});

describe('cipulse on a GitLab project', () => {
  it('audits a public project without a token: times, no setup split, and only gitlab.com is called', async () => {
    const s = serveGitlab(fdroid());
    const { code, out, err } = await run(['gitlab:fdroid/fdroidserver', '--fail-on', 'never', '-v'], s.fetch);
    expect(err).toBe('');
    expect(code).toBe(0);
    expect(out).toContain('gitlab.com/fdroid/fdroidserver');
    expect(out).toContain('merge request');
    expect(out).toContain('runs/no-logs');
    expect(out).toContain('not split: no job had its phases read');
    expect(out).not.toContain('step by step');
    expect(out).not.toContain('budget/setup');
    expect(out).toMatch(/compute minutes/);
    expect(out).toContain('1 CI file read from gitlab.com at');
    expect(s.calls.every((c) => c.url.startsWith('https://gitlab.com/api/v4/'))).toBe(true);
    expect(s.calls.some((c) => /\/trace$/.test(c.url))).toBe(false);
    for (const c of s.calls) {
      expect(JSON.stringify(c.headers)).not.toContain(GITHUB_TOKEN);
      expect(c.headers['PRIVATE-TOKEN']).toBeUndefined();
    }
  });

  it('reads job logs with a token and splits setup out', async () => {
    const fx = fdroid();
    const logs: Record<number, string> = {};
    for (const jobs of Object.values(fx.jobs)) for (const j of jobs) logs[j.id] = STANDARD;
    const s = serveGitlab(fx, logs);
    const { out } = await run(['gitlab:fdroid/fdroidserver', '--fail-on', 'never', '--logs', '5', '--json'], s.fetch, {
      GITLAB_TOKEN,
    });
    const r = JSON.parse(out) as Report;
    expect(r.provider).toBe('gitlab');
    expect(r.findings.some((f) => f.id === 'budget/setup')).toBe(true);
    expect(r.findings.find((f) => f.id === 'runs/no-logs')?.status).toBe('INFO');
    const traces = s.calls.filter((c) => /\/trace$/.test(c.url));
    expect(traces.length).toBeGreaterThan(0);
    expect(traces.every((c) => c.headers['PRIVATE-TOKEN'] === GITLAB_TOKEN)).toBe(true);
    expect(out).not.toContain(GITLAB_TOKEN);
  });

  it('never prints the GitLab token when it is rejected', async () => {
    const fetch: FetchLike = async () => ({
      status: 401,
      headers: { get: () => null },
      text: async () => `{"message":"401 Unauthorized ${GITLAB_TOKEN}"}`,
    });
    const { code, err } = await run(['gitlab:g/p'], fetch, { GITLAB_TOKEN });
    expect(code).toBe(2);
    expect(err).toContain('gitlab.com rejected the token (401). Set GITLAB_TOKEN');
    expect(err).not.toContain(GITLAB_TOKEN);
  });

  it('compares before and after a commit', async () => {
    const fx = fdroid();
    const times = fx.pipelines.map((p) => p.created_at).sort();
    const mid = times[Math.floor(times.length / 2)]!;
    const s = serveGitlab(fx, {}, { ['b'.repeat(40)]: mid });
    const { code, out } = await run(
      ['compare', 'gitlab:fdroid/fdroidserver', '--after', 'bbbbbbb', '--markdown', '--fail-on', 'never'],
      s.fetch,
    );
    expect(code).toBe(0);
    expect(out).toContain('## CI before and after: gitlab.com/fdroid/fdroidserver');
    expect(s.calls.some((c) => c.url.includes('created_before='))).toBe(true);
    expect(s.calls.some((c) => c.url.includes('created_after='))).toBe(true);
  });

  it('a self-managed instance gets its own API root and no compute bill', async () => {
    const fx = { ...fdroid(), host: 'git.example.org' };
    const s = serveGitlab(fx);
    const { out } = await run(['https://git.example.org/fdroid/fdroidserver', '--json', '--fail-on', 'never'], s.fetch);
    const r = JSON.parse(out) as Report;
    expect(r.host).toBe('git.example.org');
    expect(r.cost.usd).toBe(0);
    expect(r.cost.note).toContain('self-managed');
    expect(s.calls.every((c) => c.url.startsWith('https://git.example.org/api/v4/'))).toBe(true);
  });

  it('refuses --workflow for GitLab', async () => {
    const { code, err } = await run(['gitlab:g/p', '-w', 'ci.yml'], serveGitlab(fdroid()).fetch);
    expect(code).toBe(2);
    expect(err).toContain('--workflow does not apply');
  });
});
