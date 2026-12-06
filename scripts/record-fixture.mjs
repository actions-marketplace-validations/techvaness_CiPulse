// Records a repository's recent Actions history as a test fixture, keeping only the fields cipulse reads.
//
//   npm run build && node scripts/record-fixture.mjs owner/repo ci.yml 50 test/fixtures/name.json [--anonymise]
//
// Only record public repositories into test/fixtures. --anonymise replaces the repository, branch names and
// commit SHAs (job and step names stay, the rules read them), for a private repo kept outside the repository.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { collect } from '../dist/index.js';
import { createClient } from '../dist/index.js';
import { findToken } from '../dist/index.js';

const [repo, workflow, n, out, flag] = process.argv.slice(2);
if (!repo || !out) {
  console.error('usage: node scripts/record-fixture.mjs owner/repo <workflow|-> <runs> <out.json> [--anonymise]');
  process.exit(2);
}
const anon = flag === '--anonymise';
const h = (s) => createHash('sha256').update(String(s)).digest('hex');
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

const fixture = { repo: { private: false }, runs: [], jobs: {}, attempts: {} };
const client = createClient({ token: findToken(), cacheDir: null });
const recording = {
  async get(path) {
    const body = await client.get(path);
    const m = /actions\/runs\/(\d+)\/attempts\/(\d+)$/.exec(path);
    if (m) fixture.attempts[`${m[1]}/${m[2]}`] = { conclusion: body.conclusion };
    else if (/^repos\/[^/]+\/[^/]+$/.test(path)) fixture.repo = { private: body.private };
    return body;
  },
  async paginate(path, key, limit) {
    const items = await client.paginate(path, key, limit);
    const m = /actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs/.exec(path);
    if (m) {
      fixture.jobs[`${m[1]}/${m[2]}`] = items.map((j) => ({
        ...pick(j, ['id', 'name', 'status', 'conclusion', 'created_at', 'started_at', 'completed_at', 'labels']),
        steps: (j.steps ?? []).map((s) => pick(s, ['name', 'number', 'conclusion', 'started_at', 'completed_at'])),
      }));
    } else {
      fixture.runs = items.map((r) => {
        const run = pick(r, [
          'id',
          'name',
          'workflow_id',
          'run_attempt',
          'event',
          'status',
          'conclusion',
          'created_at',
          'head_sha',
          'head_branch',
          'path',
        ]);
        if (anon) {
          run.head_sha = h(run.head_sha).slice(0, 40);
          run.head_branch = run.head_branch ? `branch-${h(run.head_branch).slice(0, 6)}` : null;
        }
        return run;
      });
    }
    return items;
  },
};

await collect(recording, { repo, workflow: workflow === '-' ? undefined : workflow, runs: Number(n) || 50 });
fixture.source = anon ? 'anonymised/repo' : repo;
fixture.workflow = workflow === '-' ? null : workflow;
writeFileSync(out, `${JSON.stringify(fixture, null, 1)}\n`);
console.log(`recorded ${fixture.runs.length} runs to ${out}`);
