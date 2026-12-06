import type { Step } from '../types.js';

/**
 * The sections GitLab Runner writes into every job log, and the bucket each belongs to. `before_script` and
 * `script` run inside `step_script`, so an install there counts as running: the workflow rules catch a missing
 * cache instead. Sections a job defines itself sit inside `step_script` and are ignored.
 */
const BUCKETS: Record<string, Step['bucket']> = {
  resolve_secrets: 'setup',
  prepare_executor: 'setup',
  prepare_script: 'setup',
  get_sources: 'setup',
  clear_worktree: 'setup',
  restore_cache: 'setup',
  download_artifacts: 'setup',
  after_script: 'teardown',
  archive_cache: 'teardown',
  archive_cache_on_failure: 'teardown',
  upload_artifacts_on_success: 'teardown',
  upload_artifacts_on_failure: 'teardown',
  cleanup_file_variables: 'teardown',
};

function bucketOf(name: string): Step['bucket'] | null {
  if (BUCKETS[name]) return BUCKETS[name];
  // step_script, and step_<name> for the steps keyword and release.
  return /^step_[A-Za-z0-9_.-]+$/.test(name) ? 'running' : null;
}

/** `section_start:1733490000:get_sources` (the section name allows letters, digits, `_`, `.` and `-`). */
const MARKER = /section_(start|end):(\d{9,11}):([A-Za-z0-9_.-]+)/g;

/**
 * The runner's phases of one job, from the section markers in its log: names, order and whole-second durations.
 * Null when the log has none of the runner's sections (an empty, erased or foreign log), so the job's split stays
 * unknown rather than zero.
 */
export function sectionsFromLog(log: string): Step[] | null {
  const open = new Map<string, number>();
  const steps: Step[] = [];
  for (const m of log.matchAll(MARKER)) {
    const [, kind, at, name] = m as unknown as [string, string, string, string];
    const bucket = bucketOf(name);
    if (!bucket) continue;
    const t = Number(at);
    if (kind === 'start') {
      if (!open.has(name)) open.set(name, t);
      continue;
    }
    const start = open.get(name);
    if (start === undefined) continue;
    open.delete(name);
    steps.push({
      name,
      number: steps.length + 1,
      conclusion: null,
      duration: Math.max(0, t - start),
      bucket,
    });
  }
  return steps.length ? steps : null;
}
