// ── M1 PR2a · inheritStep: a rewriter that BUILDS a new op from plan ops keeps their step (design §2(b), the 5 constructors) ──
//
// A spread copies STEP_TAG; a constructor that builds a fresh object (a chart grid from several ops, a capability's expansion,
// a deferred op re-aimed after a create) does not — so it calls inheritStep(newOp, consumedOps). Off, no op carries a tag:
// newOp comes back untouched (the identity). One step consumed → that tag. Several → the first, with the others in `also`
// (a merged op is about all of them; the screen-tag census checks every input step stays covered). Never throws.
import { STEP_TAG } from './types'

export function inheritStep(newOp, consumed) {
  try {
    if (!newOp || typeof newOp !== 'object') return newOp
    const tags = (Array.isArray(consumed) ? consumed : [consumed]).map(o => (o && typeof o === 'object' ? o[STEP_TAG] : null)).filter(Boolean)
    if (!tags.length || newOp[STEP_TAG]) return newOp
    const steps = [...new Set(tags.filter(t => t.row === tags[0].row).map(t => t.step))]
    newOp[STEP_TAG] = Object.freeze(steps.length > 1 ? { row: tags[0].row, step: steps[0], also: Object.freeze(steps.slice(1)) } : tags[0])
    return newOp
  } catch { return newOp }
}

/** Every step an op carries (its tag's step and any `also`). */
export const stepsOfTag = (op) => { const t = op && op[STEP_TAG]; return t ? [t.step, ...(t.also || [])] : [] }
