// Renders assets/demo.svg, an animated terminal, from a REAL cipulse run. The run history is a seeded, made-up
// repository (acme/shop) served by an offline fetch, so the picture shows exactly what the CLI prints and never
// exposes anyone's private CI. Run: npm run assets (after npm run build)
// With --gitlab it renders assets/demo-gitlab.svg instead, from the recorded public fdroid/fdroidserver pipelines
// (test/fixtures/gitlab-fdroidserver.json), read the way an anonymous user reads them: no job logs.
import { Buffer } from 'node:buffer';
import { readFileSync, writeFileSync } from 'node:fs';

process.env.FORCE_COLOR = '1';
delete process.env.NO_COLOR;
const { main } = await import('../dist/index.js');

const COLORS = { 31: '#ff7b72', 32: '#3fb950', 33: '#d29922', 36: '#79c0ff' };
const FG = '#e6edf3';
const DIM = '#7d8590';

// ---------------------------------------------------------------- a believable, slow-ish CI history

let seed = 20261206;
function rand() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const jitter = (s, spread) => Math.max(1, Math.round(s + (rand() * 2 - 1) * spread));
const T0 = Date.parse('2026-11-06T09:00:00Z');
const iso = (s) => new Date(T0 + s * 1000).toISOString().replace('.000Z', 'Z');

const SETUP = () => [
  ['Set up job', jitter(2, 1)],
  ['Run actions/checkout@v4', jitter(3, 1)],
  ['Run actions/setup-node@v4', jitter(4, 2)],
  ['Install dependencies', jitter(40, 9)],
];
const TAIL = () => [
  ['Post Run actions/checkout@v4', 1],
  ['Complete job', 0],
];
/** The workflow the demo history ran: no cancel-in-progress, no install cache, and a test retry hiding flakes. */
const CI_YML = `name: CI
on: [pull_request, push]
jobs:
  lint:
    name: Lint
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
      - name: Install dependencies
        run: npm ci
      - run: npm run lint
  typecheck:
    name: Typecheck
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
      - name: Install dependencies
        run: npm ci
      - run: npm run typecheck
  unit:
    name: Unit tests
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
      - name: Install dependencies
        run: npm ci
      - run: npm test
  build:
    name: Build
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
      - name: Install dependencies
        run: npm ci
      - run: npm run build
  e2e:
    name: E2E (Playwright)
    needs: build
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
      - name: Install dependencies
        run: npm ci
      - name: Install Playwright browsers
        run: npx playwright install --with-deps
      - run: npx playwright test --retries=2
`;

const JOBS = [
  { name: 'Lint', steps: () => [...SETUP(), ['Run npm run lint', jitter(14, 3)], ...TAIL()] },
  { name: 'Typecheck', steps: () => [...SETUP(), ['Run npm run typecheck', jitter(27, 5)], ...TAIL()] },
  { name: 'Unit tests', steps: () => [...SETUP(), ['Run npm test', jitter(96, 22)], ...TAIL()] },
  { name: 'Build', steps: () => [...SETUP(), ['Run npm run build', jitter(41, 6)], ...TAIL()] },
  {
    name: 'E2E (Playwright)',
    needs: 'Build',
    steps: () => [
      ...SETUP(),
      ['Install Playwright browsers', jitter(34, 6)],
      ['Run npx playwright test --retries=2', jitter(104, 30)],
      ...TAIL(),
    ],
  },
];

let id = 47_100_000_000;
let jobId = 9_000_000;
const fixture = { runs: [], jobs: {}, attempts: {} };
for (let i = 0; i < 120; i++) {
  const at = i * 21_000 + Math.round(rand() * 6000);
  const runId = id++;
  const flaky = i % 37 === 5;
  const attempt = flaky ? 2 : 1;
  const conclusion = i % 13 === 4 ? 'failure' : i % 17 === 9 ? 'cancelled' : 'success';
  const ends = {};
  const jobs = JOBS.map((j) => {
    const created = j.needs ? ends[j.needs] : at + jitter(2, 1);
    const started = created + jitter(j.needs ? 4 : 3, 2);
    let t = started;
    const steps = j.steps().map(([name, d], n) => {
      const s = { name, number: n + 1, conclusion: 'success', started_at: iso(t), completed_at: iso(t + d) };
      t += d;
      return s;
    });
    ends[j.name] = t;
    return {
      id: jobId++,
      name: j.name,
      status: 'completed',
      conclusion: 'success',
      created_at: iso(created),
      started_at: iso(started),
      completed_at: iso(t),
      labels: ['ubuntu-latest'],
      steps,
    };
  });
  fixture.runs.push({
    id: runId,
    name: 'CI',
    workflow_id: 7,
    run_attempt: attempt,
    event: i % 10 < 7 ? 'pull_request' : 'push',
    status: 'completed',
    conclusion,
    created_at: iso(at),
    head_sha: rand().toString(16).slice(2).padEnd(40, '0'),
    head_branch: 'feature',
  });
  fixture.jobs[`${runId}/${attempt}`] = jobs;
  if (flaky) fixture.attempts[`${runId}/1`] = { conclusion: 'failure' };
}
fixture.runs.reverse();

function respond(status, body, headers = {}) {
  return { status, headers: { get: (n) => headers[n.toLowerCase()] ?? null }, text: async () => JSON.stringify(body) };
}
async function fetch(url) {
  const u = new URL(url);
  const page = Number(u.searchParams.get('page') ?? '1');
  let m;
  if ((m = /runs\/(\d+)\/attempts\/(\d+)\/jobs$/.exec(u.pathname)))
    return respond(200, { jobs: fixture.jobs[`${m[1]}/${m[2]}`] });
  if ((m = /runs\/(\d+)\/attempts\/(\d+)$/.exec(u.pathname))) return respond(200, fixture.attempts[`${m[1]}/${m[2]}`]);
  if (u.pathname.endsWith('/contents/.github/workflows')) {
    return respond(200, [{ name: 'ci.yml', path: '.github/workflows/ci.yml', type: 'file', size: CI_YML.length }]);
  }
  if (u.pathname.endsWith('/contents/.github/workflows/ci.yml')) {
    return respond(200, { encoding: 'base64', content: Buffer.from(CI_YML).toString('base64') });
  }
  if (u.pathname.endsWith('/runs')) {
    const next = new URL(url);
    next.searchParams.set('page', String(page + 1));
    const link = page * 100 < fixture.runs.length ? { link: `<${next}>; rel="next"` } : {};
    return respond(200, { workflow_runs: fixture.runs.slice((page - 1) * 100, page * 100) }, link);
  }
  return respond(200, { private: true });
}

/** The recorded GitLab project, served offline. */
function gitlabFetch() {
  const fx = JSON.parse(readFileSync(new URL('../test/fixtures/gitlab-fdroidserver.json', import.meta.url), 'utf8'));
  const text = (status, body, headers = {}) => ({
    status,
    headers: { get: (n) => headers[n.toLowerCase()] ?? null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  return async (url) => {
    const u = new URL(url);
    const p = u.pathname;
    let m;
    if (p.endsWith('/pipelines')) {
      const page = Number(u.searchParams.get('page') ?? '1');
      const per = Number(u.searchParams.get('per_page') ?? '20');
      return text(200, fx.pipelines.slice((page - 1) * per, page * per));
    }
    if ((m = /\/pipelines\/(\d+)\/jobs$/.exec(p))) return text(200, fx.jobs[m[1]] ?? []);
    if (p.endsWith('/raw')) return text(200, fx.ci);
    if (p.endsWith('/trace')) return text(401, { message: '401 Unauthorized' });
    return text(200, fx.info);
  };
}

const gitlab = process.argv.includes('--gitlab');
const CMD = gitlab
  ? ['gitlab:fdroid/fdroidserver', '--runs', '30']
  : ['acme/shop', '--workflow', 'ci.yml', '--runs', '120'];

let text = '';
// --json, --markdown or --html prints that report instead, for the README examples and screenshots.
const asFormat = ['--json', '--markdown', '--html'].find((f) => process.argv.includes(f));
await main([...CMD, ...(asFormat ? [asFormat] : [])], {
  fetch: gitlab ? gitlabFetch() : fetch,
  env: gitlab ? {} : { GITHUB_TOKEN: 'demo' },
  exec: () => '',
  cacheDir: null,
  stdout: (s) => (text += s),
  stderr: (s) => (text += s),
});
if (asFormat) {
  process.stdout.write(text);
} else {
  const out = gitlab ? 'assets/demo-gitlab.svg' : 'assets/demo.svg';
  writeFileSync(new URL(`../${out}`, import.meta.url), terminal(text));
  console.log(out);
}

// ---------------------------------------------------------------- ANSI to SVG

function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Splits one line of ANSI text into styled runs. */
/* eslint-disable no-control-regex -- parsing ANSI escape codes is the point */
function runs(line) {
  const out = [];
  let color = FG;
  let bold = false;
  let dim = false;
  for (const part of line.split(/(\x1b\[[0-9;]*m)/)) {
    const m = /^\x1b\[([0-9;]*)m$/.exec(part);
    if (!m) {
      // Block characters keep their width in SVG fonts; the light shade does not, so draw the track as dark blocks.
      for (const piece of part.split(/(░+)/)) {
        if (!piece) continue;
        if (piece.startsWith('░')) out.push({ text: '█'.repeat(piece.length), color: '#30363d', bold: false });
        else out.push({ text: piece, color: dim ? DIM : color, bold });
      }
      continue;
    }
    for (const code of m[1].split(';').map(Number)) {
      if (code === 0) [color, bold, dim] = [FG, false, false];
      else if (code === 1) bold = true;
      else if (code === 2) dim = true;
      else if (code === 22) [bold, dim] = [false, false];
      else if (code === 39) color = FG;
      else if (COLORS[code]) color = COLORS[code];
    }
  }
  return out;
}

function terminal(raw) {
  const lines = raw.replace(/\n+$/, '').split('\n');
  const LH = 20;
  const TOP = 78;
  const width = 1180;
  const height = TOP + lines.length * LH + 18;
  const body = lines
    .map((line, i) => {
      const spans = runs(line)
        .map((r) => `<tspan fill="${r.color}"${r.bold ? ' font-weight="700"' : ''}>${esc(r.text)}</tspan>`)
        .join('');
      return `<text x="24" y="${TOP + i * LH}" class="l" style="animation-delay:${(1.4 + i * 0.045).toFixed(2)}s">${spans}</text>`;
    })
    .join('\n  ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${gitlab ? 'cipulse auditing 30 GitLab pipelines of fdroid/fdroidserver without a token: p50 and p95 per trigger and per job, compute minutes per hosted runner, and findings from .gitlab-ci.yml with fixes' : 'cipulse auditing 120 runs of a sample repository: p50 and p95 per trigger and per job, a step breakdown of the slowest job, where the time goes, an estimated bill, and findings with fixes'}">
  <style>
    text { font: 13.5px ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace; white-space: pre; }
    .l { opacity: 0; animation: in .25s ease-out forwards; }
    .typed { clip-path: inset(0 100% 0 0); animation: type 1s steps(30) .3s forwards; }
    @keyframes in { to { opacity: 1; } }
    @keyframes type { to { clip-path: inset(0 0 0 0); } }
    @media (prefers-reduced-motion: reduce) { .l, .typed { animation: none; opacity: 1; clip-path: none; } }
  </style>
  <rect width="${width}" height="${height}" rx="12" fill="#0d1117"/>
  <rect width="${width}" height="36" rx="12" fill="#161b22"/>
  <rect y="24" width="${width}" height="12" fill="#161b22"/>
  <circle cx="22" cy="18" r="6" fill="#ff5f57"/><circle cx="42" cy="18" r="6" fill="#febc2e"/><circle cx="62" cy="18" r="6" fill="#28c840"/>
  <text x="${width / 2}" y="23" text-anchor="middle" fill="${DIM}" style="font-size:12px">${gitlab ? '~' : '~/code/shop'}</text>
  <text x="24" y="60"><tspan fill="#3fb950">$</tspan> <tspan fill="${FG}" class="typed">npx cipulse ${gitlab ? 'gitlab:fdroid/fdroidserver --runs 30' : '--workflow ci.yml --runs 120'}</tspan></text>
  ${body}
</svg>
`;
}
