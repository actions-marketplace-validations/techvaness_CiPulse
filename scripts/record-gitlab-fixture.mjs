// Records a public GitLab project's recent pipelines as a test fixture, keeping only the fields cipulse reads (no
// user names, emails or runner addresses). Reads anonymously, so job logs are not recorded.
// Run: node scripts/record-gitlab-fixture.mjs group/project 30 test/fixtures/gitlab-name.json [host]
import { writeFileSync } from 'node:fs';

const [project, count = '30', out, host = 'gitlab.com'] = process.argv.slice(2);
if (!project || !out) {
  console.error('usage: node scripts/record-gitlab-fixture.mjs group/project 30 out.json [host]');
  process.exit(2);
}
const api = `https://${host}/api/v4/projects/${encodeURIComponent(project)}`;

async function get(url, text = false) {
  const res = await fetch(url, { headers: { 'User-Agent': 'cipulse-fixture-recorder' } });
  if (!res.ok) throw new Error(`${res.status} for ${new URL(url).pathname}`);
  return text ? res.text() : res.json();
}

const info = await get(api);
const pipelines = (await get(`${api}/pipelines?scope=finished&per_page=${Number(count)}&order_by=id&sort=desc`)).map(
  (p) => ({ id: p.id, status: p.status, source: p.source, ref: p.ref, sha: p.sha, created_at: p.created_at }),
);
const jobs = {};
for (const p of pipelines) {
  const list = await get(`${api}/pipelines/${p.id}/jobs?include_retried=true&per_page=100`);
  jobs[p.id] = list.map((j) => ({
    id: j.id,
    name: j.name,
    stage: j.stage,
    status: j.status,
    created_at: j.created_at,
    started_at: j.started_at,
    finished_at: j.finished_at,
    duration: j.duration,
    queued_duration: j.queued_duration,
    allow_failure: j.allow_failure,
    tag_list: j.tag_list,
    runner: j.runner ? { is_shared: j.runner.is_shared, runner_type: j.runner.runner_type } : null,
  }));
}
const ciPath = info.ci_config_path || '.gitlab-ci.yml';
let ci = null;
try {
  ci = await get(`${api}/repository/files/${encodeURIComponent(ciPath)}/raw?ref=${pipelines[0].sha}`, true);
} catch {
  // a project whose CI file cannot be read records without it
}
writeFileSync(
  out,
  `${JSON.stringify(
    {
      source: `https://${host}/${project}, recorded ${new Date().toISOString().slice(0, 10)}`,
      host,
      project,
      info: { visibility: info.visibility, ci_config_path: info.ci_config_path ?? null },
      pipelines,
      jobs,
      ci,
    },
    null,
    1,
  )}\n`,
);
console.log(`${out}: ${pipelines.length} pipelines, ${Object.values(jobs).flat().length} jobs`);
