import { budgetRules } from './budgets.js';
import { coverageRules } from './coverage.js';
import { flakinessRules } from './flakiness.js';
import { workRules } from './work.js';
import { workflowRules } from './workflow.js';
import type { Rule } from './types.js';

export const builtinRules: Rule[] = [
  ...coverageRules,
  ...budgetRules,
  ...workRules,
  ...workflowRules,
  ...flakinessRules,
];
export { BUDGETS } from './budgets.js';
export type { AuditContext, Rule } from './types.js';
