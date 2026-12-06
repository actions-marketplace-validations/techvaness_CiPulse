import type { Comparison } from '../compare.js';
import type { Report } from '../types.js';

/** DEL, C1 controls and the two Unicode line separators. */
const UNSAFE = new RegExp('[\\u007f-\\u009f\\u2028\\u2029]', 'g');

/**
 * The whole report as JSON. JSON.stringify already escapes C0 controls; DEL and C1 are escaped too, so a
 * hostile job name cannot reach a terminal that prints the file raw.
 */
export function json(report: Report | Comparison): string {
  return JSON.stringify(report, null, 2).replace(UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
