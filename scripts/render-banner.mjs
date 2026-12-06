// Draws the animated README banner in a dark and a light theme: a pulse line, and one job split into the four
// buckets cipulse measures. Run: npm run assets
import { writeFileSync } from 'node:fs';

const THEMES = {
  dark: { bg1: '#0d1117', bg2: '#161b22', text: '#e6edf3', muted: '#8b949e', track: '#30363d', pill: '#21262d' },
  light: { bg1: '#ffffff', bg2: '#f6f8fa', text: '#1f2328', muted: '#59636e', track: '#d0d7de', pill: '#eaeef2' },
};
const BUCKET = { waiting: '#8b949e', setup: '#d29922', running: '#2f81f7', teardown: '#a371f7' };
/** Three jobs, seconds per bucket: before and after a speed-up, so the banner tells the story. */
const JOBS = [
  [
    'before',
    [
      ['waiting', 9],
      ['setup', 48],
      ['running', 132],
      ['teardown', 3],
    ],
  ],
  [
    'after',
    [
      ['waiting', 2],
      ['setup', 9],
      ['running', 41],
      ['teardown', 2],
    ],
  ],
];
const PULSE = 'M0 40 H70 L82 40 L92 12 L104 70 L116 22 L126 52 L134 40 H230';

function banner(t) {
  const scale = 250 / 192;
  const rows = JOBS.map(([label, parts], r) => {
    let x = 560;
    const y = 96 + r * 58;
    const segs = parts
      .map(([b, s], i) => {
        const w = Math.max(3, Math.round(s * scale));
        const seg = `<rect x="${x}" y="${y}" width="${w}" height="20" rx="3" fill="${BUCKET[b]}" class="seg" style="animation-delay:${(0.4 + r * 0.6 + i * 0.15).toFixed(2)}s"/>`;
        x += w + 2;
        return seg;
      })
      .join('');
    const total = parts.reduce((s, [, v]) => s + v, 0);
    return `<text x="560" y="${y - 8}" class="small">${label}</text>
    <text x="${x + 8}" y="${y + 15}" class="num pop" style="animation-delay:${(1 + r * 0.6).toFixed(2)}s">${total}s</text>
    ${segs}`;
  }).join('\n    ');
  const legend = Object.entries(BUCKET)
    .map(
      ([b, c], i) =>
        `<circle cx="${566 + i * 78}" cy="222" r="5" fill="${c}"/><text x="${576 + i * 78}" y="226" class="small">${b}</text>`,
    )
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="260" viewBox="0 0 900 260" role="img" aria-label="cipulse: an honest CI speed audit. A job split into waiting, setup, running and teardown, before and after a speed-up">
  <style>
    .title { font: 800 52px system-ui, -apple-system, 'Segoe UI', sans-serif; fill: ${t.text}; letter-spacing: -1.5px; }
    .tag { font: 400 18px system-ui, -apple-system, 'Segoe UI', sans-serif; fill: ${t.muted}; }
    .small { font: 600 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: ${t.muted}; }
    .cmd { font: 600 15px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: ${t.text}; }
    .num { font: 700 13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: ${t.text}; }
    .pulse { stroke-dasharray: 400; stroke-dashoffset: 400; animation: draw 1.8s ease-out .1s forwards; }
    .seg { transform-box: fill-box; transform-origin: left; transform: scaleX(0); animation: grow .6s cubic-bezier(.2,.8,.2,1) forwards; }
    .pop { opacity: 0; animation: pop .4s ease-out forwards; }
    .cursor { animation: blink 1s steps(1) infinite; }
    @keyframes draw { to { stroke-dashoffset: 0; } }
    @keyframes grow { to { transform: scaleX(1); } }
    @keyframes pop { to { opacity: 1; } }
    @keyframes blink { 50% { opacity: 0; } }
    @media (prefers-reduced-motion: reduce) {
      .pulse { animation: none; stroke-dashoffset: 0; }
      .seg { animation: none; transform: none; }
      .pop { animation: none; opacity: 1; }
      .cursor { animation: none; }
    }
  </style>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${t.bg1}"/><stop offset="1" stop-color="${t.bg2}"/></linearGradient>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f85149"/><stop offset=".5" stop-color="#d29922"/><stop offset="1" stop-color="#3fb950"/></linearGradient>
  </defs>
  <rect x=".5" y=".5" width="899" height="259" rx="16" fill="url(#bg)" stroke="${t.track}"/>
  <path d="${PULSE}" transform="translate(40 34)" fill="none" stroke="url(#g)" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" class="pulse"/>
  <text x="40" y="160" class="title">cipulse</text>
  <text x="42" y="192" class="tag">How fast is your CI, honestly?</text>
  <rect x="40" y="208" width="186" height="34" rx="8" fill="${t.pill}"/>
  <text x="56" y="230" class="cmd">$ npx cipulse<tspan class="cursor"> ▍</tspan></text>
  <text x="560" y="56" class="small">one job, p50</text>
    ${rows}
  ${legend}
</svg>
`;
}

for (const [name, theme] of Object.entries(THEMES)) {
  writeFileSync(new URL(`../assets/banner-${name}.svg`, import.meta.url), banner(theme));
}
console.log('assets/banner-dark.svg, assets/banner-light.svg');
