// app/src/components/chart/builder/authoring/colorRules.js
//
// ─── ⭐ PHASE 5 — PER-BAR COLOUR RULES AND CONDITIONAL CLOUDS, AS DATA ─────────
//
// A RISING rule ("green while it rises") and an ABOVE/BELOW cloud ("green where the
// fast line is above the slow") each read a hidden 0/1 column, the Builder's own
// `colorMode: 'column:<key>'` idiom (`value_c`). That column's tree is DERIVED from
// the output(s) it colours, so it is recognised STRUCTURALLY — its tree IS the
// derivation — never by a flag. One module, read by the patch engine (which writes
// and re-derives them), the compact view and the read-back (which describe them).
//
// ⛔ AN UNKNOWN BAR TAKES NO RULE COLOUR. A conversation-made definition is
// semantics 2 (`binder.unknownColourRule`): an unknown condition is no condition,
// so the line keeps its own colour there and a cloud leaves the bar unshaded.

import { astHash } from '../../engine/ast/parse'
import { outputTreeOf } from '../../engine/outputType'
import { declaredInputs } from '../../engine/ast/lint'
import { STATES_SUFFIX, PAINT_STATE_KEYS, statesFrom, decomposeStateTree, RELATION_WORDS, decomposeRampTree } from './colorStates'
import { describeTree, conditionWords } from './expansionWords'
import { ruleColoursOf, withRuleColours } from '../paletteInputs'

export const COLOR_HELPER_SUFFIX = '_c'
export const FILL_HELPER_SUFFIX = '_fc'
export const COLOR_RULES = Object.freeze(['sign', 'rising', 'condition', 'none'])

/** `x > x[1]` — the canonical spelling (an offset of an offset folds). */
export function risingTree(t) {
  const back = t && t.type === 'offset' && Number.isInteger(t.value)
    ? { type: 'offset', value: t.value + 1, args: t.args }
    : { type: 'offset', value: 1, args: [t] }
  return { type: 'op', name: '>', args: [t, back] }
}

/** `a > b`. */
export const aboveTree = (a, b) => ({ type: 'op', name: '>', args: [a, b] })

export function sameTree(a, b) {
  try { return !!a && !!b && astHash(a) === astHash(b) } catch { return false }
}

const plotOf = (def, key) => ((def && def.plots) || []).find((p) => p && p.key === key) || null

/**
 * The helper columns of a DEFINITION: `Map<helperKey, {owner, kind: 'rising'|'cloud'}>`.
 * A column is a helper only when its plot is hidden, its key is the owner's key +
 * the suffix, the owner's mode names it, and its tree is exactly the derivation.
 */
export function helpersOfDefinition(def) {
  const out = new Map()
  for (const p of (def && def.plots) || []) {
    if (!p || typeof p.key !== 'string') continue
    const own = outputTreeOf(def, p.key)
    if (!own) continue
    const ck = `${p.key}${COLOR_HELPER_SUFFIX}`
    if (p.colorMode === `column:${ck}`) {
      const h = plotOf(def, ck)
      if (h && h.hidden === true && sameTree(outputTreeOf(def, ck), risingTree(own))) out.set(ck, { owner: p.key, kind: 'rising' })
    }
    const fk = `${p.key}${FILL_HELPER_SUFFIX}`
    if (p.fill && p.fill.colorMode === `column:${fk}` && typeof p.fill.with === 'string') {
      const h = plotOf(def, fk)
      const w = outputTreeOf(def, p.fill.with)
      if (h && h.hidden === true && w && sameTree(outputTreeOf(def, fk), aboveTree(own, w))) out.set(fk, { owner: p.key, kind: 'cloud' })
    }
    // ⭐ BATCH 2 — a multi-state colour's hidden STATE column (`colorStates.js`).
    const sk = `${p.key}${STATES_SUFFIX}`
    if (p.colorMode === `column:${sk}` && Array.isArray(p.colorPalette)) {
      const h = plotOf(def, sk)
      if (h && h.hidden === true && statesFrom({ helperTree: outputTreeOf(def, sk), palette: p.colorPalette })) out.set(sk, { owner: p.key, kind: 'states' })
    }
    // ⭐ visual step 4 — a colour ramp's hidden POSITION column (`colorStates.rampTree`)
    if (p.colorMode === `column:${sk}` && p.colorGradient && !Array.isArray(p.colorPalette)) {
      const h = plotOf(def, sk)
      if (h && h.hidden === true && decomposeRampTree(outputTreeOf(def, sk), own)) out.set(sk, { owner: p.key, kind: 'ramp' })
    }
  }
  // ⭐ BATCH 2 — the candles' / background's STATE column.
  for (const paint of (def && def.paints) || []) {
    const key = paint && PAINT_STATE_KEYS[paint.kind]
    if (!key || paint.colorMode !== `column:${key}` || !Array.isArray(paint.colorPalette)) continue
    const h = plotOf(def, key)
    if (h && h.hidden === true && statesFrom({ helperTree: outputTreeOf(def, key), palette: paint.colorPalette })) out.set(key, { owner: null, kind: 'paint-states', channel: paint.kind })
  }
  return out
}

/** ⭐ BATCH 2 — a state list in member words (`describeTree` for a formula state). */
function statesWithWords(def, read) {
  if (!read) return null
  const scope = declaredInputs(def)
  const words = (s) => {
    if (s.relation) return RELATION_WORDS[s.relation]
    try { return conditionWords(s.when, scope) || describeTree(s.when, scope) } catch { return 'its condition' }
  }
  return { ...read, states: read.states.map((s) => ({ ...s, words: words(s) })) }
}

const STATE_WORDS_MAX = 44
/** A state's condition in short words; the coloured line's own maths is not spelled out again ("above 70"). */
function stateWords(cond, owner, nameOf) {
  const own = (n) => (n && owner && sameTree(n, owner) ? { type: 'series', name: 'the value' }
    : n && Array.isArray(n.args) ? { ...n, args: n.args.map(own) } : n)
  return nameOf(own(cond)).replace(/^The value (?=above|below|at or|equals|not equal)/, '').replace(/The value/g, 'the value')
}

/**
 * ⭐⭐ (lane U, `paletteInputs.js`) The settings of every line coloured by state, named by its conditions ("Extension
 * colour: RSI 14 above 70"), re-derived after a patch so a moved threshold moves its label. `fresh`: the rows whose
 * states this patch set; only those take the stored-as-inputs shape (a saved document is never converted by an
 * unrelated change). `nameOf`: `derivedName.nameOfTree` (handed in: that module reads this one). IN PLACE.
 */
export function settlePaletteInputs(rows, { fresh = new Set(), nameOf }) {
  const at = (k) => rows.find((r) => r && r.key === k) || null
  for (const row of rows) {
    const colours = ruleColoursOf(row)
    const helper = colours && String(row.colorMode).startsWith('column:') ? at(row.colorMode.slice('column:'.length)) : null
    const states = colours && helper && helper.key === `${row.key}${STATES_SUFFIX}` && Array.isArray(row.colorPalette)
      ? statesFrom({ helperTree: helper.ast, palette: colours, ownerTree: row.ast }) : null
    const rising = helper && helper.key === `${row.key}${COLOR_HELPER_SUFFIX}`
    // a histogram coloured by its sign already has its two colours in the panel (`presentation.resolveSignColors`)
    const pair = colours && !Array.isArray(row.colorPalette) && (row.colorMode === 'sign' ? row.style !== 'histogram' : !!helper)
    if (!(states || pair) || !(row.paletteInputs || fresh.has(row.key))) { delete row.paletteInputs; continue }
    // a condition another line of the indicator IS is called by that line's name; one too long to read is numbered
    const said = (tree, n) => {
      const named = rows.find((r) => r !== row && r.label && r.ast && sameTree(r.ast, tree))
      const words = named ? named.label : stateWords(tree, row.ast, nameOf)
      return words.length <= STATE_WORDS_MAX ? words : `state ${n + 1}`
    }
    const words = states
      ? [...states.states.map((s, n) => (s.relation ? RELATION_WORDS[s.relation] : said(s.when, n))), ...(states.otherwise !== undefined ? ['otherwise'] : [])]
      : row.colorMode === 'sign' ? ['above zero', 'below zero'] : rising ? ['rising', 'not rising'] : [said(helper.ast, 0), 'otherwise']
    const head = row.label ? `${row.label} colour` : 'Colour'
    const seen = new Map()
    const labels = words.map((w) => {
      const t = `${head}: ${w}`
      seen.set(t, (seen.get(t) || 0) + 1)
      return seen.get(t) > 1 ? `${t} (${seen.get(t)})` : t
    })
    row.paletteInputs = { labels, full: states ? states.otherwise !== undefined : true }
    if (fresh.has(row.key) && helper && (states || rising)) helper.settingless = true
  }
}

/** ⭐ BATCH 2 — the candle / background states of a definition: `[{channel, states, otherwise?}]`. */
export function paintStatesOf(def, helpers = helpersOfDefinition(def)) {
  const out = []
  for (const paint of (def && def.paints) || []) {
    const key = paint && PAINT_STATE_KEYS[paint.kind]
    if (!key || !helpers.has(key) || paint.colorMode !== `column:${key}`) continue
    const read = statesWithWords(def, statesFrom({ helperTree: outputTreeOf(def, key), palette: paint.colorPalette }))
    if (read) out.push({ channel: paint.kind, ...read })
  }
  return out
}

/** A plot's colour rule in the conversation's words (definition-level). */
export function plotColorRule(def, stored, helpers = helpersOfDefinition(def)) {
  if (!stored || !stored.colorMode) return null
  const plot = withRuleColours(stored, def && def.inputs)
  // ⭐ BATCH 2 — up to four condition-driven colours (`colorStates.js`).
  const sk = `${plot.key}${STATES_SUFFIX}`
  if (plot.colorMode === `column:${sk}` && helpers.get(sk) && helpers.get(sk).kind === 'states') {
    const read = statesWithWords(def, statesFrom({ helperTree: outputTreeOf(def, sk), palette: plot.colorPalette,
      ownerTree: outputTreeOf(def, plot.key) }))
    if (read) return { rule: 'states', ...read }
  }
  // ⭐ visual step 4 — a colour ramp: the value on a gradient
  if (plot.colorMode === `column:${sk}` && helpers.get(sk) && helpers.get(sk).kind === 'ramp' && plot.colorGradient) {
    const r = decomposeRampTree(outputTreeOf(def, sk))
    if (r) return { rule: 'ramp', from: plot.colorGradient.from, to: plot.colorGradient.to, low: r.low, high: r.high }
  }
  if (plot.colorMode === 'sign' && plot.colorUp && plot.colorDown) return { rule: 'sign', up: plot.colorUp, down: plot.colorDown }
  if (String(plot.colorMode).startsWith('column:') && plot.colorUp && plot.colorDown
    && !plot.colorPalette && !plot.colorGradient && !plot.colorPacked) {
    const key = plot.colorMode.slice('column:'.length)
    const h = helpers.get(key)
    if (h && h.owner === plot.key && h.kind === 'rising') return { rule: 'rising', up: plot.colorUp, down: plot.colorDown }
    return { rule: 'condition', when: key, up: plot.colorUp, down: plot.colorDown }
  }
  return { rule: 'imported' }
}

/** A plot's fill in the conversation's words (definition-level). */
export function plotFillRule(def, plot, helpers = helpersOfDefinition(def)) {
  const f = plot && plot.fill
  if (!f || typeof f.with !== 'string') return null
  const base = {
    with: f.with,
    ...(typeof plot.fillColor === 'string' ? { color: plot.fillColor } : {}),
    ...(Number.isFinite(plot.fillOpacity) ? { opacity: plot.fillOpacity } : {}),
  }
  if (!f.colorMode) return base
  if (String(f.colorMode).startsWith('column:') && f.colorUp && f.colorDown && !f.colorPalette) {
    const key = f.colorMode.slice('column:'.length)
    const h = helpers.get(key)
    if (h && h.owner === plot.key && h.kind === 'cloud') return { ...base, colorAbove: f.colorUp, colorBelow: f.colorDown }
    return { ...base, when: key, colorAbove: f.colorUp, colorBelow: f.colorDown }
  }
  return { ...base, imported: true }
}

/** The helper columns of a Builder ROW MODEL (`{rows: [{key, ast, hidden, colorMode,
 *  fill}]}`): the same structural test as `helpersOfDefinition`, on rows. */
export function helperKeysOfRows(rows, { ramps = true } = {}) {
  const out = new Set()
  const list = Array.isArray(rows) ? rows : []
  const at = (k) => list.find((r) => r && r.key === k) || null
  for (const o of list) {
    if (!o || !o.ast) continue
    const ck = `${o.key}${COLOR_HELPER_SUFFIX}`
    const h = at(ck)
    if (h && h.hidden === true && o.colorMode === `column:${ck}` && sameTree(h.ast, risingTree(o.ast))) out.add(ck)
    const fk = `${o.key}${FILL_HELPER_SUFFIX}`
    const f = at(fk)
    const w = o.fill && typeof o.fill.with === 'string' ? at(o.fill.with) : null
    if (f && w && w.ast && f.hidden === true && o.fill.colorMode === `column:${fk}` && sameTree(f.ast, aboveTree(o.ast, w.ast))) out.add(fk)
    // ⭐ BATCH 2 — a multi-state colour's STATE column
    const sk = `${o.key}${STATES_SUFFIX}`
    const s = at(sk)
    if (s && s.hidden === true && s.ast && o.colorMode === `column:${sk}` && decomposeStateTree(s.ast)) out.add(sk)
    // ⭐ visual step 4 — a colour RAMP's position column (2026-12-12: left out, it was named as a second output,
    // "RSI 14 · (RSI 14 minus 30) divided by 40")
    if (ramps && s && s.hidden === true && s.ast && o.colorMode === `column:${sk}` && o.colorGradient
      && decomposeRampTree(s.ast, o.ast)) out.add(sk)
  }
  // ⭐ BATCH 2 — the candles' / background's STATE column (a hidden row of its own)
  for (const key of Object.values(PAINT_STATE_KEYS)) {
    const s = at(key)
    if (s && s.hidden === true && s.ast && decomposeStateTree(s.ast)) out.add(key)
  }
  return out
}
