// app/src/components/chart/pineExport/pineExportCheck.js
//
// ─── ⭐⭐ G13: AN EXPORT IS CHECKED AGAINST UCT'S OWN PINE ENGINE BEFORE IT IS OFFERED ─────────
//
//   checkPineExport(definition, { bars?, opts?, partial?, door? })
//     -> { ok: true, script, compared: {outputs, bars}, maxDiff }
//      | { ok: false, reason, refusals? }
//
// The export's CHECK form (`exportPine(def, {check: true})`: the same computed values, each plotted
// plainly) is run through UCT's Pine engine (`memberPaneDefinition`, the door a pasted Pine script goes
// through, whichever of its lanes it picks) over the same bars as the formula's own `computeHeadless`,
// and every output must agree on every bar: both unknown, or equal within a float epsilon. Only then is
// the member's script offered. ⛔ This is a check against UCT's Pine engine on UCT's bars. It says
// nothing about TradingView, and the words on the page never claim it does.

import { exportPine } from './pineExport'
import { computeHeadless } from '../engine/headlessCompute'
import { referenceBars, referenceOptions } from '../engine/referenceSeries'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'

/** Two values agree: both unknown, or equal within this relative epsilon (and absolute below 1). */
export const CHECK_EPSILON = 1e-9

export function sameValue(a, b) {
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.isNaN(a) && Number.isNaN(b)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return a === b
  return Math.abs(a - b) <= CHECK_EPSILON * Math.max(1, Math.abs(a))
}

/** The formula side of the check: the definition with exactly the checked columns drawn, in plot order. */
export function checkedFormulaDefinition(def, columns) {
  const keep = new Set(columns)
  return {
    ...def,
    plots: (def.plots || []).filter((p) => p && keep.has(p.key)).map((p) => ({ ...p, hidden: false, style: 'line' })),
  }
}

/** Compare two headless answers output by output, bar by bar. */
export function compareOutputs(formula, pine) {
  if (formula.length !== pine.length) {
    return { ok: false, reason: `the Pine script gave ${pine.length} values per bar where the indicator gives ${formula.length}` }
  }
  let maxDiff = 0
  let bars = 0
  const diffs = []
  for (let k = 0; k < formula.length; k += 1) {
    const a = formula[k].values
    const b = pine[k].values
    if (a.length !== b.length) return { ok: false, reason: `output ${formula[k].key} has ${b.length} bars in Pine and ${a.length} in UCT` }
    bars = Math.max(bars, a.length)
    for (let i = 0; i < a.length; i += 1) {
      if (!sameValue(a[i], b[i])) {
        diffs.push({ output: formula[k].key, bar: i, uct: a[i], pine: b[i] })
        break
      }
      if (Number.isFinite(a[i])) maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i]))
    }
  }
  if (diffs.length) {
    const d = diffs[0]
    return { ok: false, diffs, output: d.output, bar: d.bar,
      reason: `output ${d.output} differs on bar ${d.bar}: UCT gives ${d.uct}, the Pine script gives ${d.pine}${diffs.length > 1 ? ` (and ${diffs.length - 1} more outputs differ: ${diffs.slice(1).map((x) => x.output).join(', ')})` : ''}` }
  }
  return { ok: true, compared: { outputs: formula.length, bars }, maxDiff }
}

/**
 * Export `def` and check the export against UCT's Pine engine.
 * @param {object} def a saved formula definition
 * @param {{bars?: object[], opts?: object, partial?: boolean, door?: Function}} [o]
 *   bars / opts  the series to check on (default: UCT's reference series and its options)
 *   door         the Pine door (default `memberPaneDefinition`; a rail passes a lane-forcing wrapper)
 */
export function checkPineExport(def, o = {}) {
  const partial = o.partial === true
  const member = exportPine(def, { partial })
  if (!member.ok) return { ok: false, reason: member.sentence, refusals: member.refusals }
  const checkForm = exportPine(def, { partial, check: true })
  if (!checkForm.ok) return { ok: false, reason: checkForm.sentence, refusals: checkForm.refusals }
  const bars = Array.isArray(o.bars) ? o.bars : referenceBars()
  const opts = o.opts || referenceOptions()
  const door = typeof o.door === 'function' ? o.door : memberPaneDefinition
  const formula = computeHeadless(checkedFormulaDefinition(def, checkForm.columns), bars, opts)
  if (formula.refusal) return { ok: false, reason: `UCT does not compute this indicator here (${formula.refusal.message}), so the export cannot be checked` }
  let pineDoc
  try {
    pineDoc = door({ source: checkForm.script, id: `pine_export_check_${def.id || 'x'}`, name: 'Pine export check' })
  } catch (err) {
    return { ok: false, reason: `UCT's Pine engine could not read the export (${String((err && err.message) || err)})` }
  }
  if (!pineDoc || !pineDoc.ok) return { ok: false, reason: `UCT's Pine engine refused the export: ${(pineDoc && pineDoc.reason) || 'no reason given'}` }
  const pine = computeHeadless(pineDoc.definition, bars, opts)
  if (pine.refusal) return { ok: false, reason: `UCT's Pine engine did not compute the export: ${pine.refusal.message}` }
  const cmp = compareOutputs(formula.outputs, pine.outputs)
  if (!cmp.ok) return { ok: false, reason: `The export did not match UCT's own values, so it is not offered: ${cmp.reason}.` }
  return { ok: true, script: member.script, dropped: member.dropped, fixed: member.fixed, notes: member.notes,
    compared: cmp.compared, maxDiff: cmp.maxDiff, lane: pineDoc.definition.compute && pineDoc.definition.compute.kind }
}
