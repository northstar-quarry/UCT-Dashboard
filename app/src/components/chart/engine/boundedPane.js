// app/src/components/chart/engine/boundedPane.js
//
// ─── A 0 TO 100 READING IS SHOWN ON ITS WHOLE RANGE, IN EVERY LANE ───────────────────────────────────────────
//
// A formula built here already frames a bounded reading on all of its range (`houseLines.wholeRange`, stamped
// as `placement.scale` when the pane is made). A Pine script and a JavaScript indicator declared none, so an
// oscillator that runs 0 to 100 was framed on whatever its line happened to do in view (38 to 62), or on its
// guide lines under the wide band, whose axis then printed a cut-off 120.
//
// What says a pane is read on a bounded range, with nothing guessed:
//   · its GUIDE LINES are the ones such a reading is drawn against: 0 and 100, 20 and 80, or 30 and 70, with
//     every other guide inside 0 to 100 (a middle line at 50); the same below zero for a %R (0 and -100,
//     -20 and -80). A setting-bound level counts at this instance's value, so a member who moves a level
//     outside the range ends the pin.
//   · a Pine translation's own TREES: every line it draws is a bounded reading (`wholeRange`, the formula
//     lane's rule), and no guide lies outside that range.
// ⛔ One guide (a lone 50, a zero line), guides that are not such a pair (±100 under a CCI, ±2 under a z-score)
// and any guide outside the range say nothing: the pane autoscales as before.
//
// The range is INFERRED, so it is offered with `within: true`: `pool.boundedRangeProvider` holds it only while
// the series' values in view lie inside it. A value outside (a reading that was never bounded) autoscales.
// A definition's own `placement.scale` is never read here: a declared range is the definition's, and wins.

import { wholeRange } from '../builder/authoring/houseLines.js'

/** The guide pairs a bounded reading is drawn against, by the range they say. */
const GUIDE_PAIRS = Object.freeze([
  Object.freeze({ min: 0, max: 100, pairs: Object.freeze([[0, 100], [20, 80], [30, 70]]) }),
  Object.freeze({ min: -100, max: 0, pairs: Object.freeze([[-100, 0], [-80, -20]]) }),
])

/** The whole range a pane's guide levels say it is read on, or null. */
export function guideRange(levels) {
  const all = (Array.isArray(levels) ? levels : []).filter((v) => typeof v === 'number' && Number.isFinite(v))
  if (all.length < 2 || all.length !== (Array.isArray(levels) ? levels.length : 0)) return null
  const has = new Set(all)
  for (const r of GUIDE_PAIRS) {
    if (!all.every((v) => v >= r.min && v <= r.max)) continue
    if (r.pairs.some(([a, b]) => has.has(a) && has.has(b))) return { min: r.min, max: r.max }
  }
  return null
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/** A guide's levels at this instance's settings (`'$key'`: the instance's value, else the setting's default). */
function levelsOf(def, instance) {
  const own = isObj(instance) && isObj(instance.inputs) ? instance.inputs : {}
  const declared = new Map((Array.isArray(def.inputs) ? def.inputs : []).filter(isObj).map((i) => [i.key, i.default]))
  const out = []
  for (const p of Array.isArray(def.plots) ? def.plots : []) {
    if (!isObj(p) || p.style !== 'hlines' || !Array.isArray(p.levels)) continue
    for (const lv of p.levels) {
      if (typeof lv === 'string' && lv.startsWith('$')) {
        const k = lv.slice(1)
        out.push(own[k] !== undefined ? Number(own[k]) : Number(declared.get(k)))
      } else out.push(lv)
    }
  }
  return out
}

/** Whose pane is read here: a Pine translation's and a JavaScript indicator's. A formula built here states its own
 *  range when its pane is made, and UCT's own indicators declare theirs. */
const fromPine = (def) => !!(def.meta && def.meta.recurrenceOrigin === 'pine') || !!(def.compute && def.compute.kind === 'runtime')
const fromScript = (def) => !!(def.compute && def.compute.kind === 'script')

/** The trees of every line a Pine translation draws, or null when one of them has none to read. */
function drawnTrees(def) {
  const c = def.compute || {}
  const trees = []
  for (const p of Array.isArray(def.plots) ? def.plots : []) {
    if (!isObj(p) || p.style === 'hlines' || p.hidden === true) continue
    const tree = isObj(c.trees) ? c.trees[p.key] : (p.key === 'value' ? c.ast : null)
    if (!isObj(tree) || p.style === 'markers') return null
    trees.push(tree)
  }
  return trees.length ? trees : null
}

/**
 * The bounded range a member's own pane is read on, `{min, max, within: true}`, or null: autoscale.
 * @param {object} def       the definition (one pane's, for an indicator of several panes)
 * @param {object} [instance] its instance: a setting-bound guide is read at the member's value
 */
export function boundedPaneRange(def, instance) {
  if (!isObj(def) || !isObj(def.placement) || def.placement.target !== 'pane') return null
  if (isObj(instance) && isObj(instance.placement) && instance.placement.target === 'price') return null
  if (!fromPine(def) && !fromScript(def)) return null
  const levels = levelsOf(def, instance)
  if (levels.some((v) => typeof v !== 'number' || !Number.isFinite(v))) return null
  let range = guideRange(levels)
  if (!range && fromPine(def) && def.compute && def.compute.kind === 'ast') {
    const trees = drawnTrees(def)
    const whole = trees ? wholeRange(trees) : null
    if (whole && levels.every((v) => v >= whole.min && v <= whole.max)) range = { min: whole.min, max: whole.max }
  }
  return range ? { min: range.min, max: range.max, within: true } : null
}
