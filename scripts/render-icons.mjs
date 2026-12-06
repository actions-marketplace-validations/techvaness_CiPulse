// Copies the Lucide icons the README uses into assets/icons, coloured so they read on light and dark themes.
// Lucide is ISC licensed (https://lucide.dev); the license header stays in every file. Run: npm run assets
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const BLUE = '#2f81f7';
/** README icon name to Lucide icon and colour. */
const ICONS = {
  why: ['target', BLUE],
  'quick-start': ['zap', '#d29922'],
  report: ['scan-search', BLUE],
  anatomy: ['timer', BLUE],
  budgets: ['gauge', '#3fb950'],
  honesty: ['shield-check', '#f85149'],
  flaky: ['repeat', '#d29922'],
  cost: ['coins', '#d29922'],
  rules: ['list-checks', BLUE],
  ci: ['workflow', BLUE],
  options: ['book-open', BLUE],
  auth: ['ban', '#8b949e'],
  library: ['code', BLUE],
  contribute: ['puzzle', '#a371f7'],
  contributors: ['heart', '#db61a2'],
  roadmap: ['map', BLUE],
  faq: ['message-circle-question-mark', BLUE],
  star: ['star', '#d29922'],
  license: ['scale', BLUE],
  pulse: ['heart-pulse', '#f85149'],
  compare: ['git-compare', '#3fb950'],
  formats: ['file-text', BLUE],
  gitlab: ['git-merge', '#fc6d26'],
};
/** Small filled dots for the bucket legend and statuses. */
const DOTS = {
  waiting: '#8b949e',
  setup: '#d29922',
  running: '#2f81f7',
  teardown: '#a371f7',
  green: '#3fb950',
  yellow: '#d29922',
  red: '#f85149',
};

const out = new URL('../assets/icons/', import.meta.url);
mkdirSync(out, { recursive: true });
for (const [name, [lucide, color]] of Object.entries(ICONS)) {
  const svg = readFileSync(new URL(`../node_modules/lucide-static/icons/${lucide}.svg`, import.meta.url), 'utf8')
    .replace('stroke="currentColor"', `stroke="${color}"`)
    .replace(/\s*class="[^"]*"/, '');
  writeFileSync(new URL(`${name}.svg`, out), svg);
}
for (const [name, color] of Object.entries(DOTS)) {
  writeFileSync(
    new URL(`dot-${name}.svg`, out),
    `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="${color}"/></svg>\n`,
  );
}
console.log(`assets/icons: ${Object.keys(ICONS).length + Object.keys(DOTS).length} icons`);
