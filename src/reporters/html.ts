import { createHash } from 'node:crypto';
import type { Comparison } from '../compare.js';
import { BUDGETS } from '../rules/budgets.js';
import { builtinRules } from '../rules/index.js';
import type { Report } from '../types.js';

/**
 * A single, self-contained HTML report: headline tiles, where the time goes, sortable job and step tables, and a
 * filterable findings table. Nothing is fetched from the network.
 *
 * Job and step names are untrusted (fork pull requests control them), so the data is embedded as JSON with `<`
 * escaped and every value is rendered with textContent, never innerHTML. The CSP allows only this page's own
 * script, by hash.
 */
export function html(report: Report): string {
  const { runs: _runs, ...rest } = report;
  void _runs;
  return page({ mode: 'audit', report: rest, titles: titles(), budgets: BUDGETS });
}

export function compareHtml(c: Comparison): string {
  const strip = (r: Report) => {
    const { runs: _r, ...rest } = r;
    void _r;
    return rest;
  };
  return page({
    mode: 'compare',
    compare: { ...c, before: strip(c.before), after: strip(c.after) },
    titles: titles(),
    budgets: BUDGETS,
  });
}

function titles(): Record<string, string> {
  return Object.fromEntries(builtinRules.map((r) => [r.id, r.title]));
}

const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);

function page(data: unknown): string {
  const json = JSON.stringify(data).replace(/</g, '\\u003c').split(LS).join('\\u2028').split(PS).join('\\u2029');
  const hash = createHash('sha256').update(SCRIPT).digest('base64');
  return TEMPLATE.replace('__HASH__', () => hash)
    .replace('__DATA__', () => json)
    .replace('__SCRIPT__', () => SCRIPT);
}

const SCRIPT = `
(function () {
  var D = JSON.parse(document.getElementById('data').textContent);
  var B = D.budgets;
  var ORDER = { FAIL: 0, WARN: 1, INFO: 2, PASS: 3 };
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function dur(s) {
    if (s === null || s === undefined) return '-';
    var r = Math.round(s);
    if (r < 60) return r + 's';
    if (r < 3600) return Math.floor(r / 60) + 'm ' + String(r % 60).padStart(2, '0') + 's';
    return Math.floor(r / 3600) + 'h ' + String(Math.floor((r % 3600) / 60)).padStart(2, '0') + 'm';
  }
  function level(v, budget) { if (v === null || v === undefined || budget === undefined) return ''; return v <= budget ? 'PASS' : v <= budget * 1.5 ? 'WARN' : 'FAIL'; }
  function tile(label, value, sub, status) {
    var t = el('div', 'tile'); t.appendChild(el('div', 'label', label));
    var v = el('div', 'value ' + (status || ''), value); t.appendChild(v);
    if (sub) t.appendChild(el('div', 'sub', sub));
    document.getElementById('tiles').appendChild(t);
  }

  // A sortable table: columns are { key, label, num, render(row) -> text, status(row) -> class }.
  function table(host, columns, rows, opts) {
    opts = opts || {};
    var wrap = el('div', 'table-wrap'); var t = el('table'); var thead = el('thead'); var hr = el('tr'); var tbody = el('tbody');
    var empty = el('div', 'empty', opts.empty || 'Nothing to show.');
    var sort = { key: opts.sortKey || columns[0].key, dir: opts.sortDir || 1 };
    columns.forEach(function (c) {
      var th = el('th'); th.scope = 'col'; if (c.num) th.className = 'num';
      var b = el('button'); b.type = 'button'; b.appendChild(el('span', null, c.label)); var ar = el('span', 'arrow'); b.appendChild(ar);
      b.addEventListener('click', function () { sort.dir = sort.key === c.key ? -sort.dir : (c.num ? -1 : 1); sort.key = c.key; draw(); });
      th.appendChild(b); hr.appendChild(th); c._th = th; c._arrow = ar;
    });
    thead.appendChild(hr); t.appendChild(thead); t.appendChild(tbody); wrap.appendChild(t); wrap.appendChild(empty); host.appendChild(wrap);
    function val(r, c) { return c.sortValue ? c.sortValue(r) : r[c.key]; }
    function draw(filter) {
      if (filter) opts.filter = filter;
      var list = rows.filter(opts.filter || function () { return true; });
      var col = columns.filter(function (c) { return c.key === sort.key; })[0];
      list.sort(function (a, b) {
        var x = val(a, col), y = val(b, col);
        if (x === null || x === undefined) return 1; if (y === null || y === undefined) return -1;
        return (x > y ? 1 : x < y ? -1 : 0) * sort.dir;
      });
      columns.forEach(function (c) {
        var active = c.key === sort.key;
        c._th.setAttribute('aria-sort', active ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none');
        c._arrow.textContent = active ? (sort.dir > 0 ? '\\u2191' : '\\u2193') : '';
      });
      tbody.textContent = '';
      list.forEach(function (r) {
        var tr = el('tr');
        columns.forEach(function (c) {
          var td = el('td', (c.num ? 'num ' : '') + (c.status ? c.status(r) : '')); td.setAttribute('data-label', c.label);
          if (c.node) td.appendChild(c.node(r)); else {
            var text = c.render ? c.render(r) : r[c.key];
            td.textContent = text === null || text === undefined || text === '' ? '-' : text;
            if (!c.num && c.truncate) { td.classList.add('trunc'); td.title = td.textContent; }
          }
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      empty.hidden = list.length > 0; t.hidden = list.length === 0;
    }
    draw();
    return draw;
  }

  function stack(parts, total) {
    var s = el('div', 'stack'); s.setAttribute('role', 'img');
    var label = [];
    parts.forEach(function (p) {
      if (!p[1]) return;
      var seg = el('span', 'seg ' + p[0]); seg.style.width = Math.max(0.5, (100 * p[1]) / (total || 1)) + '%'; seg.title = p[0] + ' ' + dur(p[1]);
      s.appendChild(seg); label.push(p[0] + ' ' + dur(p[1]));
    });
    s.setAttribute('aria-label', label.join(', '));
    return s;
  }

  document.getElementById('density').addEventListener('change', function (e) { document.documentElement.style.setProperty('--row', e.target.value); });

  if (D.mode === 'audit') audit(D.report); else compare(D.compare);

  function audit(r) {
    document.title = 'cipulse: ' + r.repo;
    document.getElementById('title').textContent = 'cipulse: ' + r.repo + (r.workflow ? ' ' + r.workflow : '');
    var left = r.window.runs - r.window.measured;
    document.getElementById('meta').textContent = r.window.runs + ' completed runs, ' + r.window.from + ' to ' + r.window.to +
      (left ? ', ' + left + ' never started and are left out' : '') + '. cipulse ' + r.version + '.';
    document.getElementById('host').textContent = r.host || 'api.github.com';
    var pr = r.byTrigger.filter(function (t) { return t.event === 'pull_request' || t.event === 'pull_request_target' || t.event === 'merge_group' || t.event === 'merge_request_event'; })[0];
    var prName = r.provider === 'gitlab' ? 'Merge request' : 'Pull request';
    var all = r.byTrigger.filter(function (t) { return t.event === 'ALL'; })[0];
    var w = pr || all;
    if (w) {
      tile((pr ? prName : 'Run') + ' result p50', dur(w.p50), 'budget ' + dur(B.prP50), level(w.p50, B.prP50));
      tile((pr ? prName : 'Run') + ' result p95', dur(w.p95), 'budget ' + dur(B.prP95), level(w.p95, B.prP95));
    }
    var slow = r.jobs.slice().sort(function (a, b) { return (b.total.p50 || 0) - (a.total.p50 || 0); })[0];
    if (slow) tile('Slowest job p50', dur(slow.total.p50), slow.name, level(slow.total.p50, B.slowestJob));
    tile('Estimated bill', '$' + r.cost.usd.toFixed(2), r.cost.minutes + (r.provider === 'gitlab' ? ' compute minutes' : ' billed minutes'), '');
    tile('Findings', r.counts.FAIL + ' fail, ' + r.counts.WARN + ' warn', r.counts.PASS + ' passed', r.counts.FAIL ? 'FAIL' : r.counts.WARN ? 'WARN' : 'PASS');

    var total = r.buckets.reduce(function (s, b) { return s + b.seconds; }, 0);
    var host = document.getElementById('time');
    if (total) {
      host.appendChild(el('h2', null, 'Where the time goes'));
      host.appendChild(stack(r.buckets.map(function (b) { return [b.bucket, b.seconds]; }), total));
      var leg = el('div', 'legend');
      r.buckets.forEach(function (b) {
        var i = el('span', 'key'); i.appendChild(el('span', 'dot ' + b.bucket));
        i.appendChild(el('span', null, b.bucket + ' ' + (b.seconds / 60).toFixed(1) + ' min (' + ((100 * b.seconds) / total).toFixed(1) + '%)' + (b.bucket === 'waiting' ? ', not billed' : '')));
        leg.appendChild(i);
      });
      host.appendChild(leg);
    }

    var jobsHost = document.getElementById('jobs');
    if (r.jobs.length) {
      jobsHost.appendChild(el('h2', null, 'Per job'));
      var maxTotal = Math.max.apply(null, r.jobs.map(function (j) { return j.total.p50 || 0; }).concat([1]));
      table(jobsHost, [
        { key: 'name', label: 'Job', truncate: true },
        { key: 'n', label: 'Runs', num: true },
        { key: 'waiting', label: 'Waiting p50', num: true, sortValue: function (j) { return j.waiting.p50; }, render: function (j) { return dur(j.waiting.p50); }, status: function (j) { return level(j.waiting.p50, B.waiting); } },
        { key: 'setup', label: 'Setup p50', num: true, sortValue: function (j) { return j.setup.p50; }, render: function (j) { return dur(j.setup.p50); }, status: function (j) { return level(j.setup.p50, B.setup); } },
        { key: 'running', label: 'Running p50', num: true, sortValue: function (j) { return j.running.p50; }, render: function (j) { return dur(j.running.p50); } },
        { key: 'total', label: 'Total p50', num: true, sortValue: function (j) { return j.total.p50; }, render: function (j) { return dur(j.total.p50); }, status: function (j) { return level(j.total.p50, B.slowestJob); } },
        { key: 'p95', label: 'Total p95', num: true, sortValue: function (j) { return j.total.p95; }, render: function (j) { return dur(j.total.p95); } },
        { key: 'shape', label: 'Shape at p50', sortValue: function (j) { return j.total.p50; }, node: function (j) {
          var s = stack([['waiting', j.waiting.p50], ['setup', j.setup.p50], ['running', j.running.p50]], maxTotal); return s; } },
      ], r.jobs, { sortKey: 'total', sortDir: -1 });
    }

    if (r.slowestJob && r.slowestJob.steps.length) {
      var sh = document.getElementById('steps');
      sh.appendChild(el('h2', null, 'Slowest job, step by step: ' + r.slowestJob.name));
      r.slowestJob.steps.forEach(function (s, i) { s.order = i; });
      table(sh, [
        { key: 'order', label: '#', num: true, render: function (s) { return String(s.order + 1); } },
        { key: 'name', label: 'Step', truncate: true },
        { key: 'bucket', label: 'Bucket', status: function (s) { return 'b-' + s.bucket; } },
        { key: 'p50', label: 'p50', num: true, sortValue: function (s) { return s.duration.p50; }, render: function (s) { return dur(s.duration.p50); } },
        { key: 'p95', label: 'p95', num: true, sortValue: function (s) { return s.duration.p95; }, render: function (s) { return dur(s.duration.p95); } },
      ], r.slowestJob.steps, { sortKey: 'order', sortDir: 1 });
    }

    findings(r.findings);
  }

  function findings(list) {
    var host = document.getElementById('findings');
    host.appendChild(el('h2', null, 'Findings'));
    var bar = el('div', 'toolbar'); var state = { status: 'issues', q: '' };
    var chips = [['issues', 'Fail and warn'], ['FAIL', 'Fail'], ['WARN', 'Warn'], ['PASS', 'Pass'], ['all', 'All']];
    var buttons = [];
    chips.forEach(function (c) {
      var n = list.filter(function (f) { return c[0] === 'all' || (c[0] === 'issues' ? f.status === 'FAIL' || f.status === 'WARN' : f.status === c[0]); }).length;
      var b = el('button', 'chip', c[1] + ' ' + n); b.type = 'button'; b.setAttribute('aria-pressed', String(c[0] === state.status));
      b.addEventListener('click', function () { state.status = c[0]; buttons.forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); draw(match); });
      buttons.push(b); bar.appendChild(b);
    });
    var q = el('input'); q.type = 'search'; q.placeholder = 'Search findings and rules'; q.setAttribute('aria-label', 'Search findings');
    q.addEventListener('input', function () { state.q = q.value.toLowerCase(); draw(match); });
    bar.appendChild(q); host.appendChild(bar);
    function match(f) {
      var s = state.status;
      var ok = s === 'all' || (s === 'issues' ? f.status === 'FAIL' || f.status === 'WARN' : f.status === s);
      var text = (f.id + ' ' + f.message + ' ' + (f.fix || '') + ' ' + f.evidence.join(' ')).toLowerCase();
      return ok && (!state.q || text.indexOf(state.q) >= 0);
    }
    list.forEach(function (f) { f.rank = ORDER[f.status]; });
    var draw = table(host, [
      { key: 'rank', label: 'Status', render: function (f) { return f.status; }, status: function (f) { return 'status ' + f.status; } },
      { key: 'id', label: 'Rule', node: function (f) { var d = el('div'); d.appendChild(el('code', null, f.id)); d.appendChild(el('div', 'muted small', D.titles[f.id] || '')); return d; } },
      { key: 'message', label: 'Finding', node: function (f) {
        var d = el('div'); d.appendChild(el('div', null, f.message));
        f.evidence.forEach(function (e) { d.appendChild(el('div', 'muted small', e)); }); return d; } },
      { key: 'fix', label: 'Fix', node: function (f) { return el('div', 'muted', f.fix || '-'); } },
    ], list, { sortKey: 'rank', sortDir: 1, filter: match, empty: 'No findings match these filters.' });
  }

  function compare(c) {
    document.title = 'cipulse compare: ' + c.repo;
    document.getElementById('host').textContent = c.before.host || 'api.github.com';
    document.getElementById('title').textContent = 'CI before and after: ' + c.repo + (c.workflow ? ' ' + c.workflow : '');
    var w = function (r) { return r.window.measured + ' runs, ' + r.window.from + ' to ' + r.window.to; };
    document.getElementById('meta').textContent = 'Before: ' + w(c.before) + '. After: ' + w(c.after) + '.';
    var head = c.summary[0];
    if (head) tile('Result p50', dur(head.after), 'was ' + dur(head.before), head.change === null ? '' : head.change <= 0 ? 'PASS' : 'FAIL');
    var p95 = c.summary[1];
    if (p95) tile('Result p95', dur(p95.after), 'was ' + dur(p95.before), p95.change === null ? '' : p95.change <= 0 ? 'PASS' : 'FAIL');
    function fmt(v, unit) { if (v === null) return '-'; return unit === 'seconds' ? dur(v) : unit === 'usd' ? '$' + v.toFixed(3) : unit === 'minutes' ? v.toFixed(1) : String(v); }
    function ch(r) {
      if (r.change === null) return '-'; if (r.change === 0) return 'no change';
      var sign = r.change > 0 ? '+' : '-'; var a = Math.abs(r.change);
      return sign + fmt(a, r.unit) + (r.ratio === null ? '' : ' (' + sign + Math.round(Math.abs(r.ratio) * 100) + '%)');
    }
    function better(r) { return r.change === null || r.change === 0 ? '' : r.change < 0 ? 'PASS' : 'FAIL'; }
    var sh = document.getElementById('jobs');
    sh.appendChild(el('h2', null, 'Summary'));
    c.summary.forEach(function (r, i) { r.order = i; });
    table(sh, [
      { key: 'order', label: 'Measure', render: function (r) { return r.label; } },
      { key: 'before', label: 'Before', num: true, render: function (r) { return fmt(r.before, r.unit); } },
      { key: 'after', label: 'After', num: true, render: function (r) { return fmt(r.after, r.unit); } },
      { key: 'change', label: 'Change', num: true, render: ch, status: better },
    ], c.summary, { sortKey: 'order', sortDir: 1 });
    var jh = document.getElementById('steps');
    jh.appendChild(el('h2', null, 'Per job, total p50'));
    table(jh, [
      { key: 'label', label: 'Job', truncate: true },
      { key: 'before', label: 'Before', num: true, render: function (r) { return dur(r.before); } },
      { key: 'after', label: 'After', num: true, render: function (r) { return dur(r.after); } },
      { key: 'change', label: 'Change', num: true, render: ch, status: better },
    ], c.jobs, { sortKey: 'change', sortDir: 1 });
    var nh = document.getElementById('findings');
    c.notes.forEach(function (n) { nh.appendChild(el('p', 'note', n)); });
  }
})();
`;

const TEMPLATE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-__HASH__'; img-src data:">
<title>cipulse report</title>
<style>
  :root {
    --bg: #ffffff; --panel: #f6f8fa; --text: #1f2328; --muted: #59636e; --line: #d8dee4; --track: #e6eaef;
    --fail: #cf222e; --warn: #9a6700; --info: #0969da; --pass: #1a7f37; --accent: #0969da; --row: 48px;
    --waiting: #8b949e; --setup: #d29922; --running: #2f81f7; --teardown: #a371f7;
    font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #0d1117; --panel: #161b22; --text: #e6edf3; --muted: #8b949e; --line: #30363d; --track: #21262d;
      --fail: #ff7b72; --warn: #d29922; --info: #79c0ff; --pass: #3fb950; --accent: #2f81f7; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font-size: 14px; line-height: 1.5; }
  main { max-width: 1180px; margin: 0 auto; padding: 32px 24px 64px; }
  h1 { font-size: 26px; margin: 0 0 4px; letter-spacing: -0.4px; }
  h2 { font-size: 16px; margin: 32px 0 10px; }
  .muted { color: var(--muted); } .small { font-size: 12.5px; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px; margin: 24px 0 8px; }
  .tile { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; }
  .tile .label { color: var(--muted); font-size: 12.5px; }
  .tile .value { font-size: 24px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .tile .sub { color: var(--muted); font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .stack { display: flex; height: 14px; border-radius: 4px; overflow: hidden; background: var(--track); min-width: 120px; }
  .seg { height: 100%; } .seg + .seg { border-left: 1px solid var(--bg); }
  .seg.waiting, .dot.waiting { background: var(--waiting); } .seg.setup, .dot.setup { background: var(--setup); }
  .seg.running, .dot.running { background: var(--running); } .seg.teardown, .dot.teardown { background: var(--teardown); }
  #time .stack { height: 22px; }
  .legend { display: flex; flex-wrap: wrap; gap: 6px 18px; margin-top: 8px; color: var(--muted); font-size: 12.5px; }
  .dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 6px; }
  .toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 12px; }
  .chip { border: 1px solid var(--line); background: var(--bg); color: var(--text); border-radius: 999px; padding: 4px 12px; font: inherit; cursor: pointer; font-variant-numeric: tabular-nums; }
  .chip[aria-pressed="true"] { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
  .chip:focus-visible, select:focus-visible, input:focus-visible, th button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  select, input[type="search"] { font: inherit; color: var(--text); background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 5px 10px; }
  input[type="search"] { flex: 1; min-width: 180px; }
  .density { display: flex; justify-content: flex-end; margin-top: 8px; }
  .table-wrap { border: 1px solid var(--line); border-radius: 10px; overflow: auto; max-height: 70vh; }
  table { width: 100%; border-collapse: separate; border-spacing: 0; }
  th, td { text-align: left; padding: 0 12px; height: var(--row); border-bottom: 1px solid var(--line); vertical-align: middle; }
  td { padding-top: 6px; padding-bottom: 6px; }
  th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  th.num button { justify-content: flex-end; }
  tbody tr:last-child td { border-bottom: 0; }
  thead th { position: sticky; top: 0; z-index: 2; background: var(--panel); font-weight: 600; font-size: 12.5px; white-space: nowrap; }
  th:first-child, td:first-child { position: sticky; left: 0; z-index: 1; background: var(--bg); }
  thead th:first-child { z-index: 3; background: var(--panel); }
  th button { all: unset; cursor: pointer; display: inline-flex; gap: 4px; align-items: center; }
  th .arrow { width: 10px; color: var(--accent); }
  tbody tr:hover td { background: var(--panel); }
  .trunc { max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .FAIL { color: var(--fail); } .WARN { color: var(--warn); } .INFO { color: var(--info); } .PASS { color: var(--pass); }
  .status { font-weight: 700; font-size: 12px; letter-spacing: .3px; white-space: nowrap; }
  .status::before { content: ''; display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; background: currentColor; }
  .b-setup { color: var(--setup); } .b-running { color: var(--running); } .b-teardown { color: var(--teardown); }
  .empty { padding: 40px; text-align: center; color: var(--muted); }
  .note { border-left: 3px solid var(--warn); padding: 6px 12px; background: var(--panel); border-radius: 4px; }
  footer { margin-top: 28px; color: var(--muted); font-size: 12.5px; }
  @media (max-width: 720px) {
    thead { display: none; }
    table, tbody, tr, td { display: block; }
    tr { border-bottom: 1px solid var(--line); padding: 10px 4px; }
    td { height: auto; border: 0; padding: 2px 12px; text-align: left !important; }
    td:first-child { position: static; }
    td[data-label]::before { content: attr(data-label) ': '; color: var(--muted); font-size: 12px; }
    .trunc { max-width: none; white-space: normal; }
  }
</style>
</head>
<body>
<main>
  <h1 id="title">cipulse report</h1>
  <div class="muted" id="meta"></div>
  <section class="tiles" id="tiles" aria-label="Headline numbers"></section>
  <div class="density"><select id="density" aria-label="Row density">
    <option value="40px">Compact</option><option value="48px" selected>Comfortable</option><option value="56px">Spacious</option>
  </select></div>
  <section id="time"></section>
  <section id="jobs"></section>
  <section id="steps"></section>
  <section id="findings"></section>
  <footer>Leads, not verdicts. Speed comes from removing waste, never from checking less. Generated by cipulse, which read only <span id="host">api.github.com</span> and uploaded nothing.</footer>
</main>
<script type="application/json" id="data">__DATA__</script>
<script>__SCRIPT__</script>
</body>
</html>
`;
