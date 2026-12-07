// ── M1 · every record() kind → its step outcome (design §1.4) ──────────────────────────────────────────────────────
//
// EXHAUSTIVE: the kind census (ledger/__census__/kindCensus.test.js) reads every `record(` call in useAgent.js from its
// AST — both branches of a conditional, and the literals handed to a local helper — and fails on a kind with no key
// here. `stop: true` marks a ROW-level stop (compound / split / follow-up loops): it is not the step it is said on, but
// the steps that never started (refused/stopped). `saved: false` is on screen, NOT saved: never counted as done (S2).

import { CAUSES } from './types'

const o = (outcome, cause, extra = {}) => Object.freeze({ outcome, cause, ...extra })

// PR-A (AUDIT-1 12-06, FINAL): a plan the model made apply/propose with no op left is a silent non-action made visible —
// the sibling of not-acted-on, so `unsupported`. Its name and group live HERE only (types.js CAUSES / ledger_stats.py
// CAUSES list it; a pin holds the three together).
export const NOT_PLANNED_OUTCOME = 'unsupported'
export const NOT_PLANNED_CAUSE = 'not-planned'
// PR-B (AUDIT-1 12-06): the not-done line for a plan with fewer changes than its planner declared (server `partial_planned`)
export const PARTIAL_PLANNED_OUTCOME = 'unsupported'
export const PARTIAL_PLANNED_CAUSE = 'partial-planned'
export const PARTIAL_PLANNED_KIND = 'partial-planned'

export const OUTCOME_MAP = Object.freeze({
  // done
  applied: o('done', 'applied'),
  noop: o('done', 'noop'),
  'nothing-pending': o('done', 'noop'),
  'chart-already-open': o('done', 'noop'),
  answered: o('done', 'answered'),
  undo: o('done', 'undone'),
  'undo-turn': o('done', 'undone'),
  'applied-unsaved': o('done', 'applied', { saved: false }),
  'undo-unsaved': o('done', 'undone', { saved: false }),
  'save-late': o('done', 'applied'),                  // { ok:false } → saved:false (outcomeOf)
  // asked
  proposed: o('asked', 'card'),
  'authoring-prompt': o('asked', 'question'),
  'clarify-arg': o('asked', 'question'),
  'clarify-count': o('asked', 'question'),
  'clarify-deictic': o('asked', 'question'),
  'clarify-draft': o('asked', 'question'),
  'clarify-every-except': o('asked', 'question'),
  'clarify-excluded': o('asked', 'question'),
  'clarify-multichart': o('asked', 'question'),
  'clarify-step-target': o('asked', 'question'),   // M1 T1: "Apply as I read it" / Cancel
  'clarify-referent': o('asked', 'question'),
  'clarify-save-target': o('asked', 'question'),
  'clarify-spatial': o('asked', 'question'),
  'clarify-target': o('asked', 'pick'),
  'clarify-target-ticker': o('asked', 'question'),
  'clarify-unnamed-chart': o('asked', 'question'),
  'clarify-watchlist-widget': o('asked', 'question'),
  'clarify-workspace': o('asked', 'question'),
  // refused
  refused: o('refused', 'rail'),
  'refused-protected': o('refused', 'protected'),
  'refused-stale': o('refused', 'stale'),
  'refused-stale-board': o('refused', 'stale'),
  'refused-stale-pick': o('refused', 'stale'),
  'refused-stale-proposal': o('refused', 'stale'),
  'refused-expired': o('refused', 'stale'),
  'refused-step-plan': o('refused', 'rail'),
  'refused-step-identity': o('refused', 'rail'),
  'refused-step-result': o('refused', 'dependency'),
  'refused-excluded': o('refused', 'excluded'),
  'nothing-left-to-change': o('refused', 'excluded'),
  'reference-refused': o('refused', 'rail'),
  'retarget-refused': o('refused', 'rail'),
  'followup-refused': o('refused', 'rail'),
  'guide-do-say': o('refused', 'rail'),
  failed: o('refused', 'failed'),
  'compound-takeback-failed': o('refused', 'failed'),
  partial: o('refused', 'rail'),                       // a deferred step dropped (useAgent.js executeInner pre-check)
  'compound-too-long': o('refused', 'limit'),
  'too-many-parts': o('refused', 'limit'),             // note(): "That touches too many parts of UCT…" (no record)
  'compound-stopped': o('refused', 'stopped', { stop: true }),
  'split-stopped': o('refused', 'stopped', { stop: true }),
  'followups-stopped': o('refused', 'stopped', { stop: true }),
  'undo-none': o('refused', 'rail'),
  'undo-refused': o('refused', 'rail'),
  'undo-refused-mismatch': o('refused', 'rail'),
  'undo-refused-protected': o('refused', 'protected'),
  dismissed: o('refused', 'member-cancelled'),
  'authoring-cancelled': o('refused', 'member-cancelled'),
  // unsupported
  'not-done': o('unsupported', 'no-capability'),
  // PR-B: the fixed "not every part was planned" line's own step (useAgent records it under this kind, never 'not-done')
  'partial-planned': o('unsupported', 'partial-planned'),
  // RESERVED for PR3's accounting (assign(step, kind)): outcomes decided by the accounting, with no record() of their own
  'dependency-stopped': o('refused', 'dependency'),
  'step-refused': o('refused', 'rail'),
  'step-noop': o('done', 'noop'),
  'step-waits-card': o('asked', 'card'),
  'verify-mismatch': o('refused', 'verify-mismatch'),     // PR4: a re-read that does not match (toward not-done)
  'taken-back': o('refused', 'taken-back'),               // a step a whole reading ran, then took back (runCompound fallBack)
})
/** The reserved accounting kinds (no record() call carries them; the kind census exempts exactly these). */
export const ACCOUNTING_KINDS = Object.freeze(['dependency-stopped', 'step-refused', 'step-noop', 'step-waits-card', 'verify-mismatch', 'taken-back'])

/** What the server recorded for a model turn the browser does not record() (disposition → outcome). */
export const ENVELOPE_MAP = Object.freeze({
  answer: o('done', 'answered'),
  // PR-A: an answer the server marked `unplanned` (the model's own apply/propose, no op left) is not answered: nothing was done
  unplanned: o(NOT_PLANNED_OUTCOME, NOT_PLANNED_CAUSE),
  // PR-B (flag on, AUDIT-1): an answer whose intent the model did not declare — done, as answered, under its own cause
  undeclared: o('done', 'undeclared'),
  clarify: o('asked', 'question'),
  unsupported: o('unsupported', 'no-capability'),
})

/** A pushed line with no record() and no envelope: the weakest evidence (only used when a step has nothing better). */
export const PUSH_ROLE_MAP = Object.freeze({
  question: o('asked', 'question'),
  error: o('refused', 'limit'),
  refusal: o('refused', 'rail'),
  receipt: o('done', 'applied'),
})

/** The step outcome one record body means, or null (an unmapped kind: the kind census fails on it). */
export function outcomeOf(body) {
  const kind = body?.outcomeData?.kind
  const m = kind ? OUTCOME_MAP[kind] : null
  if (!m) return null
  if (kind === 'save-late' && body.outcomeData.ok === false) return { ...m, saved: false }
  return m
}

// (a sanity check at import: every cause named here is one of the frozen causes of its outcome)
for (const [k, v] of Object.entries({ ...OUTCOME_MAP, ...ENVELOPE_MAP, ...PUSH_ROLE_MAP })) {
  if (!CAUSES[v.outcome]?.includes(v.cause)) throw new Error(`ledger/outcomes: ${k} → ${v.outcome}/${v.cause} is not a frozen cause`)
}
