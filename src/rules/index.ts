import { budgetRules } from './budgets.js';
import { coverageRules } from './coverage.js';
import { flakinessRules } from './flakiness.js';
import type { Rule } from './types.js';

export const builtinRules: Rule[] = [...coverageRules, ...budgetRules, ...flakinessRules];
export { BUDGETS } from './budgets.js';
export type { AuditContext, Rule } from './types.js';
