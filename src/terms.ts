import type { Provider } from './types.js';

/** The words each provider uses, so a GitLab report says merge request and pipeline. */
export interface Terms {
  /** `pull request` or `merge request`. */
  pr: string;
  /** `run` or `pipeline`. */
  run: string;
  /** Where to look when runs never start. */
  neverRanFix: string;
}

const GITHUB: Terms = {
  pr: 'pull request',
  run: 'run',
  neverRanFix:
    'Open one of these runs on GitHub: a billing or spending limit, a runner label nobody serves, or an invalid workflow file stops jobs before they start.',
};

const GITLAB: Terms = {
  pr: 'merge request',
  run: 'pipeline',
  neverRanFix:
    'Open one of these pipelines on GitLab: used-up compute minutes, a tag no runner serves, or an invalid .gitlab-ci.yml stops jobs before they start.',
};

export function terms(p: Provider | undefined): Terms {
  return p === 'gitlab' ? GITLAB : GITHUB;
}

/** `pull request` to `Pull request`. */
export function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
