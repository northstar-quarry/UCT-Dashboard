// app/src/components/chart/builder/memberPane/costRoute.js
//
// ─── ⭐⭐ ROUTE BY COST (Engine 73 (#1711)): MOVE A HOST DOCUMENT ONLY WHEN THE RUN DRAWS THE SAME PICTURE ──
//
// docs/pine/evidence/2026-11-17-host-lane-cost/EVIDENCE.md. The member door asks the HOST lane first.
// A host document whose recurrences cost more than a long task (`engine/hostLaneCost.js`) is offered
// to the runtime lane, which computes in a worker, and is MOVED there only when that lane builds it,
// admits it (kill list, allowlist, capability verdict: `runtimeLaneDefinition`'s own checks) and its
// document draws EXACTLY what the host document draws. This module is that last check.
//
// ⛔ WHY IT EXISTS: measured on the committed corpus, the runtime document of 7 of the 14 expensive
// scripts it builds draws a DIFFERENT picture: seven markers fewer (opening-range), two arrows fewer and
// sixteen rows the host hides (cpr), and, until engine 129 drew the run's bands (`runFills.js`), no fills. A move that
// draws less is not a speed fix, so those stay on the host lane. ⛔ Nor is one that takes a setting away: a band whose
// colour is the script's own input on the host document moves only where the run offers that input too (session-hilo's
// "Fills" colour, whose default the run cannot read as a fixed colour).
//
// ⭐ The picture is compared as the documents declare it, never by computing: every visible plot by
// the translation output it draws (the vendor harness's own row mapping, `ourSide.js`) and its style,
// and the counts of fills, horizontal lines and paints, and whether it draws objects.

/** The code a cost route that stays on the host lane is told by when the pictures differ. */
export const COST_ROUTE_SURFACE = 'cost-route:surface'

import { plotValueIsNaLiteral } from '../../engine/otherSymbols.js'

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x)

/** What one door answer draws. `built` is `memberPaneDefinition`'s `{definition, rows, translation}`. */
export function drawnSurfaceOf(built) {
  const def = built && built.definition
  const plots = isObj(def) && Array.isArray(def.plots) ? def.plots : []
  const outIndexByAst = new Map()
  for (const [index, o] of ((built && built.translation && built.translation.outputs) || []).entries()) {
    if (o && o.ast) outIndexByAst.set(o.ast, index)
  }
  const rowByKey = new Map(((built && built.rows) || []).filter(isObj).map((r) => [r.key, r]))
  const visible = []
  for (const p of plots) {
    // (a plot that carries a band is still a plot: hidden on one lane and drawn on the other is a different picture)
    if (!isObj(p) || p.hidden || p.style === 'hlines') continue
    const row = rowByKey.get(p.key)
    const output = row && Number.isInteger(row.output) ? row.output
      : (row && row.ast && outIndexByAst.has(row.ast) ? outIndexByAst.get(row.ast) : null)
    // a visible plot with no output is named by its own key, which no other document shares
    visible.push(`${output === null ? `key:${p.key}` : `out:${output}`}:${p.style || 'line'}`)
  }
  const ops = isObj(def) && isObj(def.objects) && Array.isArray(def.objects.ops) ? def.objects.ops : []
  return {
    visible: visible.sort(),
    fills: plots.filter((p) => isObj(p) && p.fill).length,
    // the script's own inputs a band's colour reads (`fillColorInput`, `fill.colorUpInput` / `colorDownInput`)
    fillInputs: [...new Set(plots.filter((p) => isObj(p) && isObj(p.fill))
      .flatMap((p) => [p.fillColorInput, p.fill.colorUpInput, p.fill.colorDownInput]).filter((k) => typeof k === 'string'))],
    inputs: isObj(def) && Array.isArray(def.inputs) ? def.inputs.map((x) => x && x.key) : [],
    hlines: plots.filter((p) => isObj(p) && p.style === 'hlines').length,
    paints: isObj(def) && Array.isArray(def.paints) ? def.paints.length : 0,
    objects: ops.length > 0,
  }
}

/** Does the runtime answer draw exactly what the host answer draws? `{ok}` or `{ok: false, code, why}`. */
export function sameDrawnSurface(host, run, { moreDrawings = false } = {}) {
  const h = drawnSurfaceOf(host)
  const r = drawnSurfaceOf(run)
  // ⭐ (2026-12-27) a line the run draws and the formula lane hides for having no value at these settings (`on ? average : na`, switched off) draws
  // nothing on either: not a different picture (a published RSI whose own average is off by default)
  const blank = (v) => {
    const o = v.startsWith('out:') && ((host && host.translation && host.translation.outputs) || [])[parseInt(v.slice(4), 10)]
    return !!o && o.hidden === true && plotValueIsNaLiteral(o.ast)
  }
  r.visible = r.visible.filter((v) => h.visible.includes(v) || !blank(v))
  const differ = []
  if (h.visible.join('|') !== r.visible.join('|')) {
    const missing = h.visible.filter((v) => !r.visible.includes(v)).length
    const extra = r.visible.filter((v) => !h.visible.includes(v)).length
    differ.push(`its plots (${missing} the run does not draw, ${extra} it draws that the formula lane does not)`)
  }
  if (h.fills !== r.fills) differ.push(`its fills (${h.fills} against ${r.fills})`)
  const gone = h.fillInputs.filter((k) => !r.inputs.includes(k))
  if (gone.length) differ.push(`the colour setting of its fills (${gone.join(', ')})`)
  if (h.hlines !== r.hlines) differ.push(`its horizontal lines (${h.hlines} against ${r.hlines})`)
  if (h.paints !== r.paints) differ.push(`its background and bar colours (${h.paints} against ${r.paints})`)
  // (`moreDrawings`: a run that draws the script's drawings itself, whole, may stand for a formula lane that lost some of them)
  const whole = moreDrawings && isObj(run.definition) && isObj(run.definition.compute) && run.definition.compute.objects === true
  if (h.objects !== r.objects && !whole) differ.push('its drawings')
  if (!differ.length) return { ok: true }
  return { ok: false, code: COST_ROUTE_SURFACE, why: `the per-bar lane would draw a different picture: ${differ.join('; ')}` }
}
