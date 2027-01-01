// app/src/components/chart/engine/paramDerived.js
//
// ─── A LENGTH WORKED OUT FROM A SETTING MOVES WITH THE SETTING ─────────────────
//
// `compute.paramManifest` names the literals a setting was folded into, which covers `sma(close, len)`. It cannot name
// `sma(close, len / 2)`: what stands in the tree is the 10 that 20 / 2 came to, and nothing said where it came from.
// ⚰️ So moving "Length" on a hand-written Hull average moved one of its three windows, and the line drawn was one nobody
// wrote; a script whose every use was worked out (`close[2 * q]`) had no setting at all.
//
// `compute.paramDerived` says it, beside the manifest:
//   exprs   the arithmetic each such literal is, in the formula's own node shapes, a parameter standing as
//           `{type: 'series', name: '<parameter id>'}`
//   places  `{treeIndex, astPath, e, whole?}`: the literal at that address is `exprs[e]`; `whole` where it counts bars
//   params  every parameter an expression reads (`sourceName`, `title`, `type`, `default`, bounds), so one that is
//           NEVER bare in a formula is still a setting
//
// ⛔ THE LITERAL IS STILL THE TREE'S. Nothing here runs per bar and no identifier reaches a window: when a setting moves,
// the new whole number is written where the old one stood (`paramInputs.js::specializeParams`), as for every locator.
// ⭐ SERVER TWIN: `api/services/param_derived.py`, held equal by `tests/fixtures/ast/param_derived_parity.json`.
// Imports nothing but the locator leaf.

import { getTree, readAt, literalValueOf } from './paramLiteral.js'
import { evalDerived, namesIn } from './ast/paramMarks.js'

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

// ── what a document holds ──

const derivedOf = (def) => {
  const d = def && def.compute && def.compute.paramDerived
  return isObj(d) && isObj(d.params) && Array.isArray(d.exprs) && Array.isArray(d.places) ? d : null
}

/** Every parameter of a document: the manifest's, and the ones only worked-out lengths read. */
export function paramEntries(def) {
  const manifest = def && def.compute && isObj(def.compute.paramManifest) ? def.compute.paramManifest : {}
  const d = derivedOf(def)
  return d ? { ...d.params, ...manifest } : manifest
}

const treeOf = (def, loc) => getTree(def, loc.treeIndex === undefined ? null : loc.treeIndex)
const pathOf = (loc) => (Array.isArray(loc.astPath) ? loc.astPath : [])

/** Does this value fit where it stands: a number, and where it counts bars a whole one of at least 1 (a shift, or a count
 *  the author wrote at 0, may be 0)? */
const fits = (loc, v, was) => v !== null && (loc.whole !== true
  || (Number.isInteger(v) && v >= (was === 0 || pathOf(loc)[pathOf(loc).length - 1] === 'value' ? 0 : 1)))
const heldAt = (def, loc) => {
  const tree = isObj(loc) ? treeOf(def, loc) : undefined
  return tree === undefined ? null : literalValueOf(readAt(tree, pathOf(loc)))
}

/** The parameters whose worked-out places no longer hold what their arithmetic says (the formula was edited by hand):
 *  none of them is offered as a setting, because moving it would move part of the line. */
export function brokenDerived(def, valueOf) {
  const out = new Set()
  const d = derivedOf(def)
  if (!d) return out
  for (const loc of d.places) {
    const expr = d.exprs[loc && loc.e]
    const now = heldAt(def, loc)
    if (now === null || evalDerived(expr, valueOf) !== now) for (const id of namesIn(expr)) out.add(id)
  }
  return out
}

/** `[{treeIndex, astPath, value}]` for every worked-out place that reads a moved parameter, or `{refused}` when a value
 *  leaves one of them without a whole number of bars. */
export function derivedWrites(def, moved, valueOf) {
  const d = derivedOf(def)
  const out = []
  if (!d) return out
  const memo = new Map()
  for (const loc of d.places) {
    if (!memo.has(loc.e)) {
      const reads = [...namesIn(d.exprs[loc.e])].some((id) => moved.has(id))
      memo.set(loc.e, reads ? { v: evalDerived(d.exprs[loc.e], valueOf) } : null)
    }
    const hit = memo.get(loc.e)
    if (!hit) continue
    if (!fits(loc, hit.v, heldAt(def, loc))) return { refused: 'a length worked out from it would not be a whole number of bars' }
    // (the scan plot's tree is written as its null-addressed locators are: in both places a document keeps it)
    const named = loc.treeIndex === undefined || loc.treeIndex === def.compute.scanPlot ? null : loc.treeIndex
    out.push({ treeIndex: named, astPath: pathOf(loc), value: hit.v })
  }
  return out
}
