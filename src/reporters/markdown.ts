import type { Comparison, DeltaRow } from '../compare.js';
import { BUDGETS } from '../rules/budgets.js';
import { against } from '../rules/types.js';
import { dur } from '../stats.js';
import { PR_EVENTS } from '../tables.js';
import { terms } from '../terms.js';
import { printable } from '../text.js';
import { workflowLine } from './pretty.js';
import type { Finding, Report, Status } from '../types.js';

const EMOJI: Record<Status, string> = { FAIL: '🔴', WARN: '🟡', INFO: '🔵', PASS: '🟢' };
const WORD_JOINER = String.fromCharCode(0x2060);

/**
 * Makes text inert in a GitHub comment or job summary (copied from prodready). Job and step names come from
 * workflow files a fork pull request can change: without this, a crafted name could add links, images, HTML or
 * @mentions to a comment posted by the repository's own bot. Code spans written by cipulse still render.
 */
export function escape(text: string): string {
  return printable(text)
    .replace(/[\n\t]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[[\]|*_~#!\\]/g, (c) => `\\${c}`)
    .replace(/@/g, `@${WORD_JOINER}`)
    .replace(/:\/\//g, `:${WORD_JOINER}//`) // no autolinked URLs
    .replace(/\bwww\./gi, (w) => `${w.slice(0, 3)}${WORD_JOINER}.`);
}

/** A code span that a backtick inside the text cannot close early (CommonMark: use a longer fence). */
export function code(text: string): string {
  const t = printable(text).replace(/[\n\t]/g, ' ');
  const longest = Math.max(0, ...(t.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const body = t.replace(/\|/g, '\\|');
  return longest ? `${fence} ${body} ${fence}` : `${fence}${body}${fence}`;
}

/**
 * Finding messages are written by cipulse but embed names from the repository. Backtick spans in them are
 * cipulse's own (`fetch-depth: 0`) and are kept as code; everything else is escaped.
 */
function prose(text: string): string {
  return text
    .split(/(`[^`]*`)/)
    .map((part) =>
      part.startsWith('`') && part.endsWith('`') && part.length > 1 ? code(part.slice(1, -1)) : escape(part),
    )
    .join('');
}

function mark(v: number | null, budget: number): string {
  return v === null ? '' : ` ${EMOJI[against(v, budget)]}`;
}

function findingsTable(findings: Finding[]): string[] {
  const issues = findings.filter((f) => f.status === 'FAIL' || f.status === 'WARN');
  if (!issues.length) return ['Every budget met, and no flaky or dishonest CI signals. 🎉'];
  const out = ['| | Rule | Finding | Fix |', '| :-: | :-- | :-- | :-- |'];
  const order = { FAIL: 0, WARN: 1, INFO: 2, PASS: 3 };
  for (const f of [...issues].sort((a, b) => order[a.status] - order[b.status])) {
    const ev = f.evidence.length ? `<br><sub>${f.evidence.map(prose).join('<br>')}</sub>` : '';
    out.push(`| ${EMOJI[f.status]} | ${code(f.id)} | ${prose(f.message)}${ev} | ${prose(f.fix ?? '')} |`);
  }
  return out;
}

/** Markdown audit for pull request comments, issues and job summaries. */
export function markdown(r: Report): string {
  const out: string[] = [];
  out.push(`## cipulse: ${escape(r.repo)}${r.workflow ? ` ${code(r.workflow)}` : ''}`);
  out.push('');
  const left = r.window.runs - r.window.measured;
  out.push(
    `_${r.window.runs} completed runs, ${r.window.from} to ${r.window.to}${left ? `, ${left} never started and are left out` : ''}. Leads, not verdicts._`,
  );
  out.push(`<sub>${escape(workflowLine(r))}.</sub>`);
  out.push('');
  if (r.window.measured) {
    out.push('| Trigger | Runs | p50 | p95 |');
    out.push('| :-- | --: | --: | --: |');
    for (const t of r.byTrigger) {
      const pr = PR_EVENTS.has(t.event);
      const p50 = `${dur(t.p50)}${pr ? mark(t.p50, BUDGETS.prP50) : ''}`;
      const p95 = `${dur(t.p95)}${pr ? mark(t.p95, BUDGETS.prP95) : ''}`;
      out.push(`| ${t.event === 'ALL' ? '**all**' : escape(t.event)} | ${t.n} | ${p50} | ${p95} |`);
    }
    out.push('');
    out.push(
      `<sub>Budgets: a ${terms(r.provider).pr} result in ${dur(BUDGETS.prP50)} at p50 and ${dur(BUDGETS.prP95)} at p95, waiting ${dur(BUDGETS.waiting)}, setup ${dur(BUDGETS.setup)}, slowest job ${dur(BUDGETS.slowestJob)}.</sub>`,
    );
    out.push('');
  }
  out.push('### Findings');
  out.push('');
  out.push(...findingsTable(r.findings));
  out.push('');
  if (r.window.measured) {
    out.push('<details><summary><b>Per job (p50 / p95)</b></summary>');
    out.push('');
    out.push('| Job | Runs | Waiting | Setup | Running | Total |');
    out.push('| :-- | --: | --: | --: | --: | --: |');
    for (const j of r.jobs) {
      const pair = (p: { p50: number | null; p95: number | null }) => `${dur(p.p50)} / ${dur(p.p95)}`;
      out.push(
        `| ${escape(j.name)} | ${j.n} | ${pair(j.waiting)}${mark(j.waiting.p50, BUDGETS.waiting)} | ${pair(j.setup)}${mark(j.setup.p50, BUDGETS.setup)} | ${pair(j.running)} | ${pair(j.total)}${mark(j.total.p50, BUDGETS.slowestJob)} |`,
      );
    }
    out.push('');
    out.push('</details>');
    out.push('');
    if (r.slowestJob?.steps.length) {
      out.push(`<details><summary><b>Slowest job, step by step: ${escape(r.slowestJob.name)}</b></summary>`);
      out.push('');
      out.push('| Step | Bucket | p50 | p95 |');
      out.push('| :-- | :-- | --: | --: |');
      for (const s of r.slowestJob.steps) {
        out.push(`| ${escape(s.name)} | ${s.bucket} | ${dur(s.duration.p50)} | ${dur(s.duration.p95)} |`);
      }
      out.push('');
      out.push('</details>');
      out.push('');
    }
    const total = r.buckets.reduce((s, b) => s + b.seconds, 0) || 1;
    out.push('<details><summary><b>Where the time goes, and the bill</b></summary>');
    out.push('');
    out.push('| Bucket | Minutes | Share |');
    out.push('| :-- | --: | --: |');
    for (const b of r.buckets) {
      out.push(
        `| ${b.bucket}${b.bucket === 'waiting' ? ' (not billed)' : ''} | ${(b.seconds / 60).toFixed(1)} | ${((100 * b.seconds) / total).toFixed(1)}% |`,
      );
    }
    out.push('');
    out.push(
      `**Estimated bill:** ${r.cost.minutes} ${r.provider === 'gitlab' ? 'compute' : 'billed'} minutes, about $${r.cost.usd.toFixed(2)}. ${escape(r.cost.note)}`,
    );
    out.push('');
    out.push('</details>');
    out.push('');
  }
  out.push(
    `<sub>Generated by [cipulse](https://github.com/techvaness/CiPulse) ${r.version}. Speed comes from removing waste, never from checking less.</sub>`,
  );
  return out.join('\n');
}

function value(v: number | null, unit: DeltaRow['unit']): string {
  if (v === null) return '-';
  if (unit === 'seconds') return dur(v);
  if (unit === 'minutes') return v.toFixed(1);
  if (unit === 'usd') return `$${v.toFixed(3)}`;
  return String(v);
}

/** `-3m 49s (-79%)`, with an arrow that reads the right way for time and cost. */
export function change(r: DeltaRow): string {
  if (r.change === null) return '-';
  if (r.change === 0) return 'no change';
  const sign = r.change > 0 ? '+' : '-';
  const abs = Math.abs(r.change);
  const amount =
    r.unit === 'seconds'
      ? dur(abs)
      : r.unit === 'usd'
        ? `$${abs.toFixed(3)}`
        : r.unit === 'minutes'
          ? abs.toFixed(1)
          : String(abs);
  const pctText = r.ratio === null ? '' : ` (${sign}${Math.round(Math.abs(r.ratio) * 100)}%)`;
  return `${sign}${amount}${pctText}`;
}

function arrow(r: DeltaRow): string {
  if (r.change === null || r.change === 0) return '';
  return r.change < 0 ? ' ⬇️' : ' ⬆️';
}

function windowText(r: Report): string {
  return `${r.window.measured} runs, ${r.window.from} to ${r.window.to}`;
}

/** The before and after table a speed-up pull request needs, ready to paste. */
export function compareMarkdown(c: Comparison): string {
  const out: string[] = [];
  out.push(`## CI before and after: ${escape(c.repo)}${c.workflow ? ` ${code(c.workflow)}` : ''}`);
  out.push('');
  const pt = (p?: { kind: string; input: string; at: string }) =>
    p ? `${p.kind} ${code(p.input)} (${p.at.slice(0, 16).replace('T', ' ')} UTC)` : '';
  out.push(`_Before: ${windowText(c.before)}${c.points.before ? `, ending at ${pt(c.points.before)}` : ''}._  `);
  out.push(`_After: ${windowText(c.after)}${c.points.after ? `, from ${pt(c.points.after)}` : ''}._`);
  out.push('');
  out.push('| | Before | After | Change |');
  out.push('| :-- | --: | --: | --: |');
  for (const r of c.summary)
    out.push(`| ${r.label} | ${value(r.before, r.unit)} | ${value(r.after, r.unit)} | ${change(r)}${arrow(r)} |`);
  out.push('');
  out.push('<details><summary><b>Per job, total p50 (p95)</b></summary>');
  out.push('');
  out.push('| Job | Before | After | Change |');
  out.push('| :-- | --: | --: | --: |');
  for (const j of c.jobs) {
    out.push(
      `| ${escape(j.label)} | ${dur(j.before)} (${dur(j.p95Before)}) | ${dur(j.after)} (${dur(j.p95After)}) | ${change(j)}${arrow(j)} |`,
    );
  }
  out.push('');
  out.push('</details>');
  out.push('');
  for (const n of c.notes) out.push(`> [!NOTE]\n> ${escape(n)}\n`);
  out.push(
    '- [ ] Nothing is checked less: the same suites, lint rules and required checks run (test counts per package before and after, or the error a removed step used to catch, planted and still caught).',
  );
  out.push('');
  out.push(`<sub>Generated by [cipulse](https://github.com/techvaness/CiPulse) ${c.before.version}.</sub>`);
  return out.join('\n');
}
