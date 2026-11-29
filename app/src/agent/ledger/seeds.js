// ── M1 PR1 · where a row's steps come from (design M1-D7, sources 2–4; the model's items are PR2b) ─────────────────
//
//   compound   compound.planCompound's steps — each with the offsets of its own words (compound.stepSpan)
//   rewrite    an NLM-1 multi-step reading of ONE typed message (runCompound `whole`): the spans are the typed message
//   derived    steps UCT built itself (the model plan's grid + "the rest on those charts"): the whole message
//   stepPlan   an NLM-1 structured step plan: one step per op, in plan order (ops tagged by index: ledger.seed(seeds, ops))
// The code never invents meaning: a step's words are offsets the reader already cut, or the whole message.

import { stepSpan } from '../compound'

const kindOf = (step) => (step?.kind === 'undo' ? 'undo' : 'write')

// (span null = the whole message: ledger.seed fills it from the words the row holds, and turns a span that does not fit
//  them into the whole message, 'derived')
/** Seeds for runCompound's steps. `whole`: an NLM-1 reading of the typed words (all or nothing). */
export function compoundSeeds(steps, { whole: rewrite = false } = {}) {
  return (steps || []).map((st) => {
    const sp = stepSpan(st)
    if (rewrite) return { kind: kindOf(st), span: null, spanSource: 'rewrite' }
    if (sp) return { kind: kindOf(st), span: { start: sp.start, end: sp.end }, spanSource: 'compound' }
    return { kind: kindOf(st), span: null, spanSource: 'derived' }
  })
}

/** One step per follow-up op of a committed change (runFollowUps: a Save's chart adds, deferred / sequential ops) — a child of
 *  the step that committed it (`parent`), and (PR3) what it depends on (`dependsOn(i, followUp)` → DepRef[]). */
export function followUpSeeds(followUps, { parent = null, dependsOn = null } = {}) {
  return (followUps || []).map((f, i) => ({
    kind: 'write', span: null, spanSource: 'derived', actions: typeof f?.action === 'string' ? [f.action] : [],
    ...(parent ? { parent } : {}),
    ...(typeof dependsOn === 'function' ? { depends_on: dependsOn(i, f) || [] } : {}),
  }))
}

/** One step per fixed "Not done: …" line (notDone.js, the NL-1 repair's dropped parts): each its own unsupported step. */
export function notDoneSeeds(lines) {
  return (lines || []).map(() => ({ kind: 'write', span: null, spanSource: 'derived' }))
}

/** One whole-message step (what the request goes on as after a whole reading was taken back: the planner reads it whole). */
export const wholeSeeds = () => [{ kind: 'write', span: null, spanSource: 'whole' }]

/** Seeds for an NLM-1 structured step plan (prepareStepPlan → { steps }): one per op, aligned with `ops` by index. */
export function stepPlanSeeds(plan) {
  return (plan?.steps || []).map(st => ({ kind: 'write', span: null, spanSource: 'stepPlan', actions: st?.action ? [String(st.action)] : [] }))
}
