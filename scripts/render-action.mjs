// Draws assets/action.svg: what the cipulse GitHub Action does on each scheduled run, and how its one issue opens,
// updates and closes as the pull request p95 moves. Illustrative weekly numbers. One file for both themes (the SVG
// follows prefers-color-scheme). Run: npm run assets
import { writeFileSync } from 'node:fs';

const C = { green: '#2da44e', yellow: '#d29922', red: '#cf222e', blue: '#2f81f7' };
// [week label, p95 seconds, what happened to the issue]
const WEEKS = [
  ['wk 1', 110, ''],
  ['wk 2', 150, ''],
  ['wk 3', 205, 'opened'],
  ['wk 4', 232, 'updated'],
  ['wk 5', 196, 'updated'],
  ['wk 6', 150, 'closed'],
  ['wk 7', 105, ''],
];
const X0 = 96;
const BASE = 262; // y of 0 seconds
const SCALE = 0.75; // px per second
const y = (s) => BASE - s * SCALE;
const BW = 44;
const GAP = 22;
const right = X0 + WEEKS.length * (BW + GAP) - GAP;

const fmt = (s) => `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
const color = (s) => (s > 180 ? C.red : s > 120 ? C.yellow : C.green);

const bars = WEEKS.map(([label, s, ev], i) => {
  const x = X0 + i * (BW + GAP);
  const chip = ev
    ? `<rect x="${x - 6}" y="${BASE + 30}" width="${BW + 12}" height="20" rx="10" class="chip ${ev}"/>
    <text x="${x + BW / 2}" y="${BASE + 44}" text-anchor="middle" class="chipt">${ev}</text>`
    : '';
  return `<rect x="${x}" y="${y(s)}" width="${BW}" height="${s * SCALE}" rx="4" fill="${color(s)}" class="bar" style="animation-delay:${(0.15 + i * 0.12).toFixed(2)}s"/>
    <text x="${x + BW / 2}" y="${y(s) - 7}" text-anchor="middle" class="val">${fmt(s)}</text>
    <text x="${x + BW / 2}" y="${BASE + 18}" text-anchor="middle" class="sub">${label}</text>
    ${chip}`;
}).join('\n    ');

const line = (s, cls, label) =>
  `<line x1="${X0 - 8}" y1="${y(s)}" x2="${right + 8}" y2="${y(s)}" class="${cls}"/>
  <text x="${X0 - 12}" y="${y(s) + 4}" text-anchor="end" class="mono">${label}</text>`;

const PX = 640;
const items = [
  [C.blue, 'Job summary', 'the full markdown report'],
  [C.yellow, 'Annotations', 'one per FAIL and WARN finding'],
  [C.green, 'Outputs', 'pr-p50, pr-p95, fails, warns'],
  ['#8250df', 'Report files', 'JSON and HTML, ready to upload'],
  [C.red, 'One issue', 'opened, updated, closed by itself'],
]
  .map(
    ([c, h, t], i) => `<circle cx="${PX + 8}" cy="${92 + i * 46}" r="6" fill="${c}"/>
  <text x="${PX + 24}" y="${96 + i * 46}" class="b">${h}</text>
  <text x="${PX + 24}" y="${114 + i * 46}" class="sub">${t}</text>`,
  )
  .join('\n  ');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="360" viewBox="0 0 900 360" role="img" aria-label="The cipulse action on a weekly schedule: pull request p95 rises past 3 minutes in week 3, so it opens an issue; it updates the issue in weeks 4 and 5; in week 6 p95 is down to 2m 30s and it closes the issue. Every run also writes the job summary, annotations, outputs and report files.">
  <style>
    .card { fill: #ffffff; stroke: #d0d7de; }
    .h { font: 700 17px system-ui, -apple-system, 'Segoe UI', sans-serif; fill: #1f2328; }
    .b { font: 700 13px system-ui, -apple-system, 'Segoe UI', sans-serif; fill: #1f2328; }
    .sub { font: 400 11.5px system-ui, -apple-system, 'Segoe UI', sans-serif; fill: #59636e; }
    .val { font: 600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: #59636e; }
    .mono { font: 600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: #59636e; }
    .budget { stroke: ${C.green}; stroke-dasharray: 5 4; }
    .fail { stroke: ${C.red}; stroke-dasharray: 5 4; }
    .axis { stroke: #d0d7de; }
    .sep { stroke: #d0d7de; }
    .chip { stroke-width: 1; }
    .chip.opened { fill: #ffebe9; stroke: ${C.red}; }
    .chip.updated { fill: #fff8c5; stroke: ${C.yellow}; }
    .chip.closed { fill: #dafbe1; stroke: ${C.green}; }
    .chipt { font: 600 11px system-ui, -apple-system, 'Segoe UI', sans-serif; fill: #1f2328; }
    .bar { transform-box: fill-box; transform-origin: bottom; transform: scaleY(0); animation: grow .5s cubic-bezier(.2,.8,.2,1) forwards; }
    @keyframes grow { to { transform: scaleY(1); } }
    @media (prefers-reduced-motion: reduce) { .bar { animation: none; transform: none; } }
    @media (prefers-color-scheme: dark) {
      .card { fill: #0d1117; stroke: #30363d; }
      .h, .b, .chipt { fill: #e6edf3; }
      .sub, .val, .mono { fill: #8b949e; }
      .axis, .sep { stroke: #30363d; }
      .chip.opened { fill: #3d1214; }
      .chip.updated { fill: #3b2e05; }
      .chip.closed { fill: #0f2e18; }
    }
  </style>
  <rect x=".5" y=".5" width="899" height="359" rx="14" class="card"/>
  <text x="${X0 - 40}" y="40" class="h">The action, once a week: pull request p95 and its one issue</text>
  <line x1="${X0 - 8}" y1="${BASE}" x2="${right + 8}" y2="${BASE}" class="axis"/>
  ${line(120, 'budget', 'budget 2m')}
  ${line(180, 'fail', 'issue 3m')}
  ${bars}
  <line x1="${PX - 24}" y1="66" x2="${PX - 24}" y2="320" class="sep"/>
  <text x="${PX}" y="66" class="b">Every run writes</text>
  ${items}
</svg>
`;
writeFileSync(new URL('../assets/action.svg', import.meta.url), svg);
console.log('assets/action.svg');
