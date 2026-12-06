import pc from 'picocolors';
import { BUDGETS } from '../rules/budgets.js';
import { against } from '../rules/types.js';
import { dur } from '../stats.js';
import { terms } from '../terms.js';
import { plural, printable } from '../text.js';
import type { Comparison, DeltaRow, Point } from '../compare.js';
import type { Percentiles, Report, Status } from '../types.js';
import { change } from './markdown.js';

const ICON: Record<Status, string> = { FAIL: '✖', WARN: '▲', INFO: 'ℹ', PASS: '✔' };
const ORDER: Record<Status, number> = { FAIL: 0, WARN: 1, INFO: 2, PASS: 3 };
const PR_EVENTS = new Set(['pull_request', 'pull_request_target', 'merge_group']);

function paint(status: Status, text: string): string {
  if (status === 'FAIL') return pc.red(text);
  if (status === 'WARN') return pc.yellow(text);
  if (status === 'PASS') return pc.green(text);
  return pc.cyan(text);
}

/** Untrusted text (job and step names) made safe and cut to `width` columns. */
function name(text: string, width: number): string {
  const s = printable(text).replace(/[\t\n]/g, ' ');
  const cut = [...s].length > width ? `${[...s].slice(0, width - 1).join('')}…` : s;
  return cut + ' '.repeat(Math.max(0, width - [...cut].length));
}

function pad(s: string, w: number): string {
  return s.padStart(w);
}

function pair(p: Percentiles, budget?: number): string {
  const a = pad(dur(p.p50), 7);
  const b = pad(dur(p.p95), 7);
  if (budget === undefined) return `${a} ${pc.dim('/')} ${b}`;
  const color = (v: number | null, s: string): string => (v === null ? s : paint(against(v, budget), s));
  return `${color(p.p50, a)} ${pc.dim('/')} ${color(p.p95, b)}`;
}

/** Width that prose (findings, notes) wraps at, so it reads in an ordinary terminal. */
const WRAP = 110;

/** Word-wraps plain text to `width` columns. A single word longer than the width keeps its own line. */
export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/ +/)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function bar(share: number, width = 20): string {
  const full = Math.round(share * width);
  return '█'.repeat(full) + '░'.repeat(width - full);
}

/** Human-readable terminal report. Passing findings are hidden unless `verbose`. */
export function pretty(report: Report, verbose = false): string {
  const out: string[] = [];
  const h = (s: string): void => {
    out.push('');
    out.push(`  ${pc.bold(s)}`);
  };
  out.push('');
  out.push(
    `  ${pc.bold('cipulse')} ${pc.dim(`v${report.version}`)}  ${report.repo}  ${pc.dim(report.workflow ?? '(all workflows)')}`,
  );
  out.push(
    `  ${pc.dim(`${plural(report.window.runs, 'completed run')}, ${report.window.from} to ${report.window.to}`)}` +
      (report.window.measured < report.window.runs
        ? pc.yellow(`  (${report.window.runs - report.window.measured} never started and are left out)`)
        : ''),
  );
  out.push(`  ${pc.dim(workflowLine(report))}`);

  if (report.window.measured > 0) {
    timings(report, out, h);
  } else {
    h('No timings');
    out.push(
      `    ${pc.yellow('No run in the window ran a single step, so there is nothing to time. See runs/never-ran below.')}`,
    );
  }

  const o = report.outcomes;
  const f = report.flakiness;
  h('Outcomes');
  out.push(
    `    ${pc.green(`${o.success} passed`)} ${pc.dim('·')} ${pc.red(`${o.failure} failed`)} ${pc.dim('·')} ${o.cancelled} cancelled` +
      (o.other ? ` ${pc.dim('·')} ${o.other} other` : '') +
      ` ${pc.dim('·')} ${plural(f.reruns.length, 'rerun')} (${f.rerunsGreen.length} turned green)`,
  );

  h('Findings');
  const shown = report.findings
    .filter((x) => verbose || x.status !== 'PASS')
    .sort((a, b) => ORDER[a.status] - ORDER[b.status]);
  if (!shown.length) out.push(`    ${pc.green('✔ every budget met and no flaky signals')}`);
  for (const x of shown) {
    const [first = '', ...rest] = wrap(`${x.message} ${x.id}`, WRAP - 11);
    const head = first.endsWith(x.id) ? `${first.slice(0, -x.id.length)}${pc.dim(x.id)}` : first;
    out.push(`    ${paint(x.status, `${ICON[x.status]} ${x.status.padEnd(4)}`)} ${head}`);
    for (const line of rest)
      out.push(`           ${line.endsWith(x.id) ? `${line.slice(0, -x.id.length)}${pc.dim(x.id)}` : line}`);
    for (const e of x.evidence) for (const line of wrap(e, WRAP - 11)) out.push(`           ${pc.dim(line)}`);
    if (x.fix) {
      wrap(x.fix, WRAP - 16).forEach((line, i) => out.push(`           ${i ? '     ' : pc.dim('fix: ')}${line}`));
    }
  }
  out.push('');
  const { FAIL, WARN, PASS } = report.counts;
  out.push(
    `  ${pc.red(`${FAIL} failed`)} ${pc.dim('·')} ${pc.yellow(plural(WARN, 'warning'))} ${pc.dim('·')} ${pc.green(`${PASS} passed`)}` +
      pc.dim('   speed comes from removing waste, never from checking less'),
  );
  out.push('');
  return out.join('\n');
}

/** The timing tables. Only called when at least one run in the window ran a job. */
function timings(report: Report, out: string[], h: (s: string) => void): void {
  h('Whole run: what the author waits for, by trigger');
  out.push(pc.dim(`    ${'trigger'.padEnd(22)}${pad('runs', 6)}  ${pad('p50', 7)}   ${pad('p95', 7)}`));
  for (const t of report.byTrigger) {
    const isPr = PR_EVENTS.has(t.event);
    const p50 = pad(dur(t.p50), 7);
    const p95 = pad(dur(t.p95), 7);
    const cells = isPr
      ? `${t.p50 === null ? p50 : paint(against(t.p50, BUDGETS.prP50), p50)}   ${t.p95 === null ? p95 : paint(against(t.p95, BUDGETS.prP95), p95)}`
      : `${p50}   ${p95}`;
    const label = t.event === 'ALL' ? pc.bold('all'.padEnd(22)) : name(t.event, 22);
    out.push(`    ${label}${pad(String(t.n), 6)}  ${cells}`);
  }
  out.push(
    pc.dim(`    budget for ${terms(report.provider).pr}s: ${dur(BUDGETS.prP50)} at p50, ${dur(BUDGETS.prP95)} at p95`),
  );

  h('Per job (p50 / p95)');
  const W = 34;
  out.push(
    pc.dim(
      `    ${'job'.padEnd(W)}${pad('n', 5)}  ${'waiting'.padStart(17)}  ${'setup'.padStart(17)}  ${'running'.padStart(17)}  ${'total'.padStart(17)}`,
    ),
  );
  for (const j of report.jobs) {
    out.push(
      `    ${name(j.name, W)}${pad(String(j.n), 5)}  ${pair(j.waiting, BUDGETS.waiting)}  ${pair(j.setup, BUDGETS.setup)}  ${pair(j.running)}  ${pair(j.total, BUDGETS.slowestJob)}`,
    );
  }
  out.push(
    pc.dim(
      `    budgets: waiting ${dur(BUDGETS.waiting)}, setup ${dur(BUDGETS.setup)}, slowest job ${dur(BUDGETS.slowestJob)}`,
    ),
  );

  if (report.slowestJob?.steps.length) {
    h(`Slowest job, step by step: ${printable(report.slowestJob.name)}`);
    for (const s of report.slowestJob.steps) {
      const tag = s.bucket === 'running' ? pc.cyan('running ') : pc.dim(s.bucket.padEnd(8));
      out.push(`    ${name(s.name, 44)} ${tag} ${pair(s.duration)}`);
    }
  }

  h('Where the time goes (sum over every job)');
  const sum = report.buckets.reduce((s, b) => s + b.seconds, 0);
  const total = sum || 1;
  if (!sum) out.push(pc.dim('    not split: no job had its phases read (see runs/no-logs)'));
  for (const b of sum ? report.buckets : []) {
    const share = b.seconds / total;
    const note = b.bucket === 'waiting' ? pc.dim('  queue time, not billed') : '';
    out.push(
      `    ${b.bucket.padEnd(9)} ${pc.cyan(bar(share))} ${pad((b.seconds / 60).toFixed(1), 8)} min ${pad((share * 100).toFixed(1), 5)}%${note}`,
    );
  }

  const c = report.cost;
  h(
    `Estimated bill: ${c.minutes} ${report.provider === 'gitlab' ? 'compute' : 'billed'} minutes, about $${c.usd.toFixed(2)}`,
  );
  const width = Math.max(12, ...c.lines.map((l) => l.runner.length));
  for (const l of c.lines) {
    const rate = l.rate === null ? 'no published rate' : `$${l.rate.toFixed(3)}/min`;
    const usd = l.usd === null ? '-' : `$${l.usd.toFixed(2)}`;
    out.push(
      `    ${l.runner.padEnd(width)} ${pad(plural(l.jobs, 'job'), 10)} ${pad(String(l.minutes), 7)} min  ${pad(rate, 18)} ${pad(usd, 9)}`,
    );
  }
  for (const line of wrap(c.note, WRAP - 4)) out.push(pc.dim(`    ${line}`));
}

/** The before and after comparison for the terminal. Faster is green, slower is red. */
export function prettyCompare(c: Comparison): string {
  const out: string[] = [''];
  out.push(
    `  ${pc.bold('cipulse compare')} ${pc.dim(`v${c.before.version}`)}  ${c.repo}  ${pc.dim(c.workflow ?? '(all workflows)')}`,
  );
  const win = (label: string, r: Report, p?: Point) =>
    `  ${pc.dim(`${label.padEnd(7)} ${plural(r.window.measured, 'run')}, ${r.window.from} to ${r.window.to}`)}${p ? pc.dim(`  (${p.kind} ${printable(p.input)})`) : ''}`;
  out.push(win('before', c.before, c.points.before));
  out.push(win('after', c.after, c.points.after));
  out.push('');
  const W = 40;
  const line = (label: string, b: string, a: string, ch: string) =>
    `    ${name(label, W)}${b.padStart(10)}  ${a.padStart(10)}  ${ch}`;
  out.push(pc.dim(line('', 'before', 'after', 'change')));
  const fmt = (v: number | null, unit: DeltaRow['unit']) =>
    v === null
      ? '-'
      : unit === 'seconds'
        ? dur(v)
        : unit === 'usd'
          ? `$${v.toFixed(3)}`
          : unit === 'minutes'
            ? v.toFixed(1)
            : String(v);
  const paintChange = (r: DeltaRow) => {
    const t = change(r);
    if (r.change === null || r.change === 0) return pc.dim(t);
    return r.change < 0 ? pc.green(t) : pc.red(t);
  };
  for (const r of c.summary) out.push(line(r.label, fmt(r.before, r.unit), fmt(r.after, r.unit), paintChange(r)));
  out.push('');
  out.push(`  ${pc.bold('Per job, total p50')}`);
  for (const j of c.jobs) out.push(line(j.label, dur(j.before), dur(j.after), paintChange(j)));
  for (const n of c.notes) {
    out.push('');
    for (const l of wrap(printable(n), WRAP - 4)) out.push(`  ${pc.yellow(l)}`);
  }
  out.push('');
  out.push(
    pc.dim(
      `  Paste it into the ${terms(c.before.provider).pr} with --markdown, and show that nothing is checked less.`,
    ),
  );
  out.push('');
  return out.join('\n');
}

/** Where the YAML rules got their input, so a silent rule is never mistaken for a passing one. */
export function workflowLine(r: Report): string {
  const what = r.provider === 'gitlab' ? 'CI file' : 'workflow file';
  if (!r.workflows) return `${what}s not read: YAML and honesty rules skipped`;
  const ok = r.workflows.files.filter((f) => !f.error).length;
  const bad = r.workflows.files.length - ok;
  const errors = r.workflows.files.filter((f) => f.error).map((f) => f.error);
  const tail = bad ? `, ${bad} could not be ${r.provider === 'gitlab' ? `used (${errors.join('; ')})` : 'parsed'}` : '';
  const skipped = r.workflows.files.reduce((n, f) => n + (f.error ? 0 : (f.includes ?? 0)), 0);
  const inc = skipped ? `, ${plural(skipped, 'include')} not followed` : '';
  return `${plural(ok, what)} read from ${r.workflows.source}${tail}${inc}`;
}
