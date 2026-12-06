## What this changes

<!-- One or two sentences. Link the issue: "Closes #12". -->

## Checklist

- [ ] Tests cover the problem case, the passing case, and when the rule does not apply
- [ ] `npm run check` passes
- [ ] Parity with `ci_audit.py` still holds (`test/parity.test.ts`), or the PR says why the numbers changed on purpose
- [ ] No suggestion in this change makes CI check less (no retries, skips, wider timeouts or continue-on-error)
- [ ] `npm run assets` was run if the terminal output changed
