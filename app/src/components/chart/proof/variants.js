// app/src/components/chart/proof/variants.js
//
// ─── ⭐⭐ G8 — VARIANTS SIDE BY SIDE · H12 — BRANCH AND COMPARE ──────────────────────────────────────────────────────
//
// A member says (or types) "try 10, 20 and 50" for one setting of an indicator. Each value is a VARIANT: an ordinary
// definition with that one setting changed, made by the one door every setting change already takes
// (`authoringSession.settingTurn`: `derivedSettings.settingPatch` -> `applyPatch`, the window validators, the name
// that follows the maths). There is no second engine and no second copy of the rules: a value the field would refuse
// is refused here with the field's words, and a value the engine would refuse is refused with the engine's words.
//
// Each variant is then read through the chart's ONE output path (`headlessCompute.computeHeadless`, handed in by the
// caller) on the bars the chart holds, beside G10's proofs (`proofBadges.proofOf`) and G7's backtest against its base
// rate (`backtestBaseRate.backtestOf`). The indicator as it is now leads the list, so the comparison always has its
// reference.
//
// H12: the winner is KEPT through the same `settingTurn`, as one step of the draft (Undo takes it back). Nothing is
// stored here: the draft's history holds the step and the store's saved versions keep the version before it once the
// member saves. `keepCheck` refuses a variant compared on another revision of the draft.
//
// ⛔⛔ NEVER A WRONG VALUE. A variant that cannot be made, cannot be computed, or has no value on any bar of this chart
//     carries `status` refused / empty and the reason by name, and no numbers at all.

import { settingTurn, previewDefinitionOf } from '../builder/authoring/authoringSession'
import { backtestOf } from './backtestBaseRate'

export const MAX_VARIANTS = 6
/** Index 0 is the indicator as it is now; the variants take the rest, in the order the member named them. */
export const VARIANT_COLOURS = Object.freeze(['#c9a84c', '#4fa3ff', '#e0569b', '#3ecf8e', '#b48cff', '#ff8a3d', '#8fd3ff'])
export const VARIANT = Object.freeze({ NOW: 'now', READY: 'ready', REFUSED: 'refused', EMPTY: 'empty' })
/** The most recent bars the side-by-side chart draws. */
export const CHART_BARS = 120

const NO_VALUES = 'Name the values to try, for example "try 10, 20 and 50".'
const STALE = 'This number has changed since the list was read. Pick the setting again.'
// a number that starts a word (no lookbehind: the Agent's rail `agentNoLookbehindStrings` keeps them out of app/src)
const NUMBER = /(^|[^\w.])(-?\d+(?:\.\d+)?)/g

/** The numbers of the member's words, each once, in the order said. */
export function parseTryValues(text) {
  const found = [...String(text || '').matchAll(NUMBER)].map((m) => m[2])
  const values = []
  for (const s of found) {
    const v = Number(s)
    if (Number.isFinite(v) && !values.includes(v)) values.push(v)
  }
  if (!values.length) return { values: [], refusal: NO_VALUES }
  if (values.length > MAX_VARIANTS) return { values: [], refusal: `Up to ${MAX_VARIANTS} values at once; that names ${values.length}.` }
  return { values, refusal: null }
}

const ASK = /^\s*(?:let'?s\s+|can you\s+|please\s+)?(?:try|compare)\s+(?:it\s+)?(?:with\s+|at\s+)?(?:the\s+)?(?:lengths?\s+|values?\s+|levels?\s+)?(?:of\s+)?-?\d/i

/**
 * Is this message a "try these values"? `{values, settingId}` when it is (`settingId` null when the indicator has
 * several settings and the words do not name one), else null: it is an ordinary turn for the conversation.
 */
export function tryAskOf(text, settings) {
  const list = Array.isArray(settings) ? settings : []
  if (!list.length || !ASK.test(String(text || ''))) return null
  const { values, refusal } = parseTryValues(text)
  if (refusal) return null
  const words = String(text).toLowerCase()
  const named = list.filter((s) => s.caption && words.includes(String(s.caption).toLowerCase()))
  return { values, settingId: list.length === 1 ? list[0].id : (named.length === 1 ? named[0].id : null) }
}

/** "length 20", and "(now)" for the indicator as it is. */
export function variantLabel(setting, value, now) {
  return `${setting.role} ${value}${now ? ' (now)' : ''}`
}

/**
 * The variants of `setting` at `values` on the authoring state `state` (the indicator as it is now leads).
 * Pure: `state` is not changed. Each row: `{value, label, colour, status, reason, def, fromRevision}`; `def` is the
 * definition the chart would draw (`previewDefinitionOf`), null for a refused row.
 */
export function branchVariants(state, setting, values, { gateCtx = {} } = {}) {
  if (!state || !state.working || !setting) return []
  const now = {
    value: setting.value, label: variantLabel(setting, setting.value, true), colour: VARIANT_COLOURS[0],
    status: VARIANT.NOW, reason: null, def: previewDefinitionOf(state), fromRevision: state.revision, setting,
  }
  const rows = [now]
  for (const value of values) {
    if (value === setting.value) continue
    const row = { value, label: variantLabel(setting, value, false), colour: VARIANT_COLOURS[rows.length % VARIANT_COLOURS.length],
      status: VARIANT.REFUSED, reason: null, def: null, fromRevision: state.revision, setting }
    rows.push(row)
    let out
    try { out = settingTurn(state, setting, value, { gateCtx }) } catch (e) { out = { ok: false, message: String((e && e.message) || e) } }
    if (!out || !out.ok || !out.state) {
      row.reason = out && out.stale ? STALE : ((out && out.message) || 'That value could not be applied.')
      continue
    }
    row.status = VARIANT.READY
    row.def = previewDefinitionOf({ working: out.state.working, base: state.base })
  }
  return rows
}

const hasValue = (o) => o && Array.isArray(o.values) && o.values.some((v) => Number.isFinite(v))

/**
 * Each made row computed on `bars` through `compute` (`computeHeadless`), with its proofs and its backtest.
 * A refused row is not computed. A row the computer refuses or throws on, or one with no value on any bar, says why.
 */
export function measureVariants(rows, { bars, compute, ctx = {}, proofOf }) {
  const list = Array.isArray(bars) ? bars : []
  return (Array.isArray(rows) ? rows : []).map((row) => {
    if (row.status !== VARIANT.NOW && row.status !== VARIANT.READY) return row
    const no = (status, reason) => ({ ...row, status, reason, outputs: null, proof: null, backtest: null })
    let out
    try {
      out = compute(row.def, list, ctx)
    } catch (err) {
      return no(VARIANT.REFUSED, String((err && err.message) || err || 'It could not be computed here.'))
    }
    if (!out || !Array.isArray(out.outputs)) {
      return no(VARIANT.REFUSED, (out && out.refusal && (out.refusal.message || out.refusal.code)) || 'It could not be computed here.')
    }
    if (!out.outputs.some(hasValue)) {
      return no(VARIANT.EMPTY, `It has no value on any of the ${list.length} bar${list.length === 1 ? '' : 's'} this chart holds.`)
    }
    const proof = proofOf(row.def)
    return { ...row, outputs: out.outputs, proof, backtest: backtestOf(row.def, out.outputs, list, { proof }) }
  })
}

/**
 * The versions together: one line per computed row, for the first output they share, over the last `CHART_BARS` bars,
 * on one scale. `{key, title, from, to, min, max, lines: [{label, colour, points: [[barIndex, value]]}]}` or null.
 */
export function variantChart(rows, bars, { window = CHART_BARS } = {}) {
  const drawn = (Array.isArray(rows) ? rows : []).filter((r) => Array.isArray(r.outputs) && r.outputs.length)
  if (!drawn.length) return null
  const first = drawn[0].outputs.find(hasValue)
  if (!first) return null
  const n = Array.isArray(bars) ? bars.length : 0
  const to = n - 1
  const from = Math.max(0, n - window)
  let min = Infinity
  let max = -Infinity
  const lines = []
  for (const r of drawn) {
    const o = r.outputs.find((x) => x && x.key === first.key)
    if (!hasValue(o)) continue
    const points = []
    for (let i = from; i <= to && i < o.values.length; i++) {
      const v = o.values[i]
      if (!Number.isFinite(v)) continue
      points.push([i, v])
      if (v < min) min = v
      if (v > max) max = v
    }
    if (points.length) lines.push({ label: r.label, colour: r.colour, value: r.value, points })
  }
  if (!lines.length) return null
  return { key: first.key, title: first.title || first.key, from, to, min, max, lines }
}

/** Why `row` cannot be kept on `state` now; null when it can (H12). */
export function keepCheck(state, row) {
  if (!row) return 'That version could not be made, so it cannot be kept.'
  if (row.status === VARIANT.NOW) return 'That is the indicator as it is now.'
  if (row.status !== VARIANT.READY || !row.def) return 'That version could not be made, so it cannot be kept.'
  if (!state || state.revision !== row.fromRevision) return 'The indicator changed after these were compared. Compare again before keeping one.'
  return null
}

const listWords = (xs) => (xs.length <= 1 ? String(xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

/** The draft's line for a kept variant: what was compared, and where the version before it still is. */
export function keptLine(row, compared, { saved = false } = {}) {
  return `Kept ${row.label} after comparing ${listWords(compared)}. Undo takes it back${saved ? ', and the saved version stays in History after you save' : ''}.`
}
