// Draws assets/anatomy.svg: how cipulse splits one job's timestamps into waiting, setup, running and teardown.
// One file for both themes (the SVG follows prefers-color-scheme). Run: npm run assets
import { writeFileSync } from 'node:fs';

const B = { waiting: '#8b949e', setup: '#d29922', running: '#2f81f7', teardown: '#a371f7' };
// [bucket, label, width]
const SEGS = [
  ['waiting', 'queued for a runner', 120],
  ['setup', 'Set up job · checkout · setup-node · install · cache', 250],
  ['running', 'your checks: lint, typecheck, tests, build', 330],
  ['teardown', 'Post · Complete job', 80],
];
const X0 = 50;
let x = X0;
const segs = SEGS.map(([b, label, w], i) => {
  const s = `<rect x="${x}" y="110" width="${w}" height="40" rx="4" fill="${B[b]}" class="seg" style="animation-delay:${(0.2 + i * 0.3).toFixed(1)}s"/>
  <text x="${x + w / 2}" y="135" text-anchor="middle" class="in">${b}</text>
  <text x="${x + w / 2}" y="174" text-anchor="middle" class="sub">${label}</text>`;
  x += w + 4;
  return s;
}).join('\n  ');
const end = x - 4;
const at = (px, label, y = 96) =>
  `<line x1="${px}" y1="${y + 6}" x2="${px}" y2="152" class="tick"/><text x="${px}" y="${y}" text-anchor="middle" class="mono">${label}</text>`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="310" viewBox="0 0 900 310" role="img" aria-label="Anatomy of a job: waiting is created_at to started_at; setup, running and teardown are its steps, sorted by name; total is started_at to completed_at, and the run's wall time ends at the last job's completed_at">
  <style>
    .card { fill: #ffffff; stroke: #d0d7de; }
    .h { font: 700 17px system-ui, -apple-system, 'Segoe UI', sans-serif; fill: #1f2328; }
    .in { font: 700 13px system-ui, -apple-system, 'Segoe UI', sans-serif; fill: #ffffff; }
    .sub { font: 400 11.5px system-ui, -apple-system, 'Segoe UI', sans-serif; fill: #59636e; }
    .mono { font: 600 11.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: #59636e; }
    .tick { stroke: #8c959f; stroke-dasharray: 3 3; }
    .brace { stroke: #8c959f; fill: none; }
    .seg { transform-box: fill-box; transform-origin: left; transform: scaleX(0); animation: grow .5s cubic-bezier(.2,.8,.2,1) forwards; }
    @keyframes grow { to { transform: scaleX(1); } }
    @media (prefers-reduced-motion: reduce) { .seg { animation: none; transform: none; } }
    @media (prefers-color-scheme: dark) {
      .card { fill: #0d1117; stroke: #30363d; }
      .h { fill: #e6edf3; }
      .sub, .mono { fill: #8b949e; }
    }
  </style>
  <rect x=".5" y=".5" width="899" height="309" rx="14" class="card"/>
  <text x="${X0}" y="44" class="h">Anatomy of one job, as cipulse measures it</text>
  ${at(X0, 'created_at')}
  ${at(X0 + 124, 'started_at')}
  ${at(end, 'completed_at')}
  ${segs}
  <path d="M${X0 + 124} 200 v8 H${end} v-8" class="brace"/>
  <text x="${(X0 + 124 + end) / 2}" y="226" text-anchor="middle" class="mono">total: what the runner is busy for, and what GitHub bills (each job rounded up to a minute)</text>
  <text x="${X0}" y="262" class="sub">Steps are sorted into buckets by name, like the fast-honest-ci audit script, plus the usual install commands.</text>
  <text x="${X0}" y="282" class="sub">A run's wall time runs from its created_at to its last job's completed_at: what a pull request author waits for.</text>
</svg>
`;
writeFileSync(new URL('../assets/anatomy.svg', import.meta.url), svg);
console.log('assets/anatomy.svg');
