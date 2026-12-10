// app/src/components/chart/builder/authoring/versionDiff.js
//
// ⭐ E4 COMPARE — WHAT DIFFERS BETWEEN TWO SAVED VERSIONS OF ONE INDICATOR, IN THE MEMBER'S WORDS (2026-12-09).
//
// Computed in the browser from the two version documents `GET /{id}/history` already served; nothing is asked of the
// server and nothing is stored. The words are the read-back's own (`readback.js`: output names, colour names, style,
// shape and position words; `derivedSettings.js`: a setting's caption), so a compare never says a thing the read-back
// would say differently.
//
//   outputs     added / removed, by key, each named by ITS OWN document
//   settings    declared inputs and the formula's tunable numbers that moved, old -> new
//   looks       colour, style, width, shown/hidden, marker shape / position / text, per output both versions have
//   other       the name, where it is drawn, the candle / background colouring, "the calculation changed"
//   script      a Pine or JavaScript version: a line diff of the two sources
//
// ⛔ A DIFFERENCE THIS CANNOT NAME IS STILL SAID: when the documents differ and none of the above caught it, the diff
// says "Other details changed." rather than "No differences". "No differences" means the two documents are the same
// (store bookkeeping aside: id, version, the carried stamps).

import { colourWords, outputNamer, STYLE_WORDS, SHAPE_WORDS, POSITION_WORDS } from './readback'
import { settingsOf } from './derivedSettings'
import { scriptOfDefinition } from './workingScript'
import { CARRIED_COMPUTE, stableJson } from './model'

export const NO_DIFFERENCES = 'No differences'
export const OTHER_DETAILS = 'Other details changed.'
export const CALCULATION_CHANGED = 'The calculation changed.'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/** A plot's `$input` reference → that input's default (`readback.resolveRef`). */
function resolveRef(def, v) {
  if (typeof v !== 'string' || !v.startsWith('$')) return v
  const spec = (Array.isArray(def.inputs) ? def.inputs : []).find((s) => isObj(s) && s.key === v.slice(1))
  return spec ? spec.default : v
}

const plotsOf = (def) => (Array.isArray(def.plots) ? def.plots : []).filter((p) => isObj(p) && typeof p.key === 'string' && p.style !== 'hlines')
const inputsOf = (def) => (Array.isArray(def.inputs) ? def.inputs : []).filter((s) => isObj(s) && typeof s.key === 'string')
const shown = (v) => (v === undefined || v === null || v === '' ? 'none' : typeof v === 'string' ? v : stableJson(v))

function safeNamer(def) {
  try { return outputNamer(def) } catch { return (k) => k }
}
function safeSettings(def) {
  try { return settingsOf(def) } catch { return [] }
}

/** What a member sees of one output's look, field by field (absent fields read as the chart's default). */
function lookOf(def, p) {
  const m = isObj(p.marker) ? p.marker : null
  return {
    colour: colourWords(resolveRef(def, p.color)),
    style: m ? 'markers' : STYLE_WORDS[p.style || 'line'] || p.style,
    width: resolveRef(def, p.width),
    hidden: p.hidden ? 'hidden' : 'shown',
    shape: m ? SHAPE_WORDS[m.shape] || m.shape : undefined,
    position: m ? POSITION_WORDS[m.position] || m.position : undefined,
    text: m ? m.text : undefined,
    size: m ? m.size : undefined,
  }
}
const LOOK_WORDS = Object.freeze({ colour: 'colour', style: 'style', width: 'width', hidden: 'shown', shape: 'marker', position: 'marker position', text: 'marker text', size: 'marker size' })

/** A document minus what the store and the dock keep for themselves (`restoreVersion.strip` + the carried stamps). */
function comparable(def) {
  if (!isObj(def)) return def
  const { id: _id, version: _v, ...rest } = def
  if (isObj(rest.compute)) {
    const compute = { ...rest.compute }
    for (const k of CARRIED_COMPUTE) delete compute[k]
    rest.compute = compute
  }
  if (isObj(rest.meta)) {
    const { semantics: _s, ...meta } = rest.meta
    rest.meta = meta
  }
  if (Array.isArray(rest.plots)) {
    rest.plots = rest.plots.map((p) => {
      if (!isObj(p)) return p
      const plain = { ...p }
      delete plain.uid
      return plain
    })
  }
  return rest
}

/** The maths of a document: `compute` without the carried stamps, and without a script's source (compared by line). */
function mathsOf(def) {
  const c = comparable(def)
  if (!isObj(c) || !isObj(c.compute)) return null
  const { source: _src, ...rest } = c.compute
  return stableJson(rest)
}

/** Lines that changed: `[{op: 'same'|'add'|'del', text, a?, b?}]` (a / b: 1-based line numbers in the old / new). */
export function lineDiff(oldText, newText, { maxCells = 4_000_000 } = {}) {
  const a = String(oldText ?? '').split(/\r?\n/)
  const b = String(newText ?? '').split(/\r?\n/)
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre += 1
  let post = 0
  while (post < a.length - pre && post < b.length - pre && a[a.length - 1 - post] === b[b.length - 1 - post]) post += 1
  const out = []
  for (let i = 0; i < pre; i += 1) out.push({ op: 'same', text: a[i], a: i + 1, b: i + 1 })
  const am = a.slice(pre, a.length - post)
  const bm = b.slice(pre, b.length - post)
  const n = am.length; const m = bm.length
  if (n && m && (n + 1) * (m + 1) <= maxCells) {
    // longest common subsequence over the middle, walked from the start
    const w = m + 1
    const t = new Uint32Array((n + 1) * w)
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        t[i * w + j] = am[i] === bm[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1])
      }
    }
    let i = 0; let j = 0
    while (i < n && j < m) {
      if (am[i] === bm[j]) { out.push({ op: 'same', text: am[i], a: pre + i + 1, b: pre + j + 1 }); i += 1; j += 1 }
      else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) { out.push({ op: 'del', text: am[i], a: pre + i + 1 }); i += 1 }
      else { out.push({ op: 'add', text: bm[j], b: pre + j + 1 }); j += 1 }
    }
    for (; i < n; i += 1) out.push({ op: 'del', text: am[i], a: pre + i + 1 })
    for (; j < m; j += 1) out.push({ op: 'add', text: bm[j], b: pre + j + 1 })
  } else {
    // too large to align line by line (or one side is empty there): the whole middle went out and came in
    am.forEach((text, i) => out.push({ op: 'del', text, a: pre + i + 1 }))
    bm.forEach((text, j) => out.push({ op: 'add', text, b: pre + j + 1 }))
  }
  for (let k = 0; k < post; k += 1) {
    out.push({ op: 'same', text: a[a.length - post + k], a: a.length - post + k + 1, b: b.length - post + k + 1 })
  }
  return out
}

/** The changed lines with `context` unchanged lines around each, gaps marked `{op: 'gap', count}`. */
export function lineHunks(ops, context = 2) {
  const keep = new Array(ops.length).fill(false)
  ops.forEach((o, i) => {
    if (o.op === 'same') return
    for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k += 1) keep[k] = true
  })
  const out = []
  let skipped = 0
  ops.forEach((o, i) => {
    if (keep[i]) {
      if (skipped) { out.push({ op: 'gap', count: skipped }); skipped = 0 }
      out.push(o)
    } else skipped += 1
  })
  if (skipped && out.length) out.push({ op: 'gap', count: skipped })
  return out
}

/**
 * What differs going FROM `fromDef` (an earlier saved version) TO `toDef` (the current one).
 * Pure; neither document is changed.
 * @returns {{same: boolean, outputsAdded: string[], outputsRemoved: string[],
 *   settings: {what, from, to}[], looks: {what, from, to}[], other: string[],
 *   script: null | {lane, ops, added, removed}}}
 */
export function versionDiff(fromDef, toDef) {
  const from = isObj(fromDef) ? fromDef : {}
  const to = isObj(toDef) ? toDef : {}
  const out = { same: false, outputsAdded: [], outputsRemoved: [], settings: [], looks: [], other: [], script: null }
  if (stableJson(comparable(from)) === stableJson(comparable(to))) { out.same = true; return out }

  const nameFrom = (from.meta && typeof from.meta.name === 'string' && from.meta.name.trim()) || ''
  const nameTo = (to.meta && typeof to.meta.name === 'string' && to.meta.name.trim()) || ''
  if (nameFrom !== nameTo) out.other.push(`Name: ${nameFrom || 'Untitled'} -> ${nameTo || 'Untitled'}`)

  // outputs, each named by its own document
  const fromNamer = safeNamer(from); const toNamer = safeNamer(to)
  const fromPlots = new Map(plotsOf(from).map((p) => [p.key, p]))
  const toPlots = new Map(plotsOf(to).map((p) => [p.key, p]))
  for (const k of toPlots.keys()) if (!fromPlots.has(k)) out.outputsAdded.push(toNamer(k))
  for (const k of fromPlots.keys()) if (!toPlots.has(k)) out.outputsRemoved.push(fromNamer(k))

  // looks of the outputs both have
  for (const [k, pTo] of toPlots) {
    const pFrom = fromPlots.get(k)
    if (!pFrom) continue
    const a = lookOf(from, pFrom); const b = lookOf(to, pTo)
    for (const field of Object.keys(LOOK_WORDS)) {
      if (stableJson(a[field] ?? null) !== stableJson(b[field] ?? null)) {
        out.looks.push({ what: `${toNamer(k)} ${LOOK_WORDS[field]}`, from: shown(a[field]), to: shown(b[field]) })
      }
    }
  }

  // declared inputs. ⭐ An input a line's colour or width reads (`"$color"`) is said once, as that line's look above.
  const lookRefs = new Set()
  for (const d of [from, to]) {
    for (const p of plotsOf(d)) {
      for (const v of [p.color, p.width]) if (typeof v === 'string' && v.startsWith('$')) lookRefs.add(v.slice(1))
    }
  }
  const inFrom = new Map(inputsOf(from).filter((s) => !lookRefs.has(s.key)).map((s) => [s.key, s]))
  const inTo = new Map(inputsOf(to).filter((s) => !lookRefs.has(s.key)).map((s) => [s.key, s]))
  const inputName = (s) => (typeof s.label === 'string' && s.label.trim()) || s.key
  for (const [k, s] of inTo) {
    const was = inFrom.get(k)
    if (!was) out.settings.push({ what: `${inputName(s)} (new setting)`, from: 'none', to: shown(s.default) })
    else if (stableJson(was.default ?? null) !== stableJson(s.default ?? null)) {
      out.settings.push({ what: inputName(s), from: shown(was.default), to: shown(s.default) })
    }
  }
  for (const [k, s] of inFrom) if (!inTo.has(k)) out.settings.push({ what: `${inputName(s)} (setting removed)`, from: shown(s.default), to: 'none' })

  // the formula's tunable numbers, matched by the place they sit
  const sFrom = new Map(safeSettings(from).map((s) => [s.id, s]))
  const sTo = safeSettings(to)
  let numbersMoved = 0
  for (const s of sTo) {
    const was = sFrom.get(s.id)
    if (was && stableJson(was.value) !== stableJson(s.value)) {
      out.settings.push({ what: s.caption || s.id, from: shown(was.value), to: shown(s.value) })
      numbersMoved += 1
    }
  }
  const sameShape = sTo.length === sFrom.size && sTo.every((s) => sFrom.has(s.id))

  // a script: its source, line by line
  const scrFrom = scriptOfDefinition(from); const scrTo = scriptOfDefinition(to)
  if (scrFrom || scrTo) {
    if (!scrFrom || !scrTo || scrFrom.lane !== scrTo.lane) {
      const kind = (s) => (!s ? 'a formula' : s.lane === 'js' ? 'a JavaScript script' : 'a Pine script')
      out.other.push(`Was ${kind(scrFrom)}, now ${kind(scrTo)}.`)
    }
    if (scrFrom && scrTo && scrFrom.source !== scrTo.source) {
      const ops = lineDiff(scrFrom.source, scrTo.source)
      out.script = { lane: scrTo.lane, ops, added: ops.filter((o) => o.op === 'add').length, removed: ops.filter((o) => o.op === 'del').length }
    }
  } else if (mathsOf(from) !== mathsOf(to) && !(numbersMoved && sameShape)) {
    out.other.push(CALCULATION_CHANGED)
  }

  const placed = (d) => (d.placement && d.placement.target === 'price' ? 'the price chart' : 'its own pane')
  if (placed(from) !== placed(to)) out.other.push(`Drawn on: ${placed(from)} -> ${placed(to)}`)
  if (stableJson(from.paints ?? []) !== stableJson(to.paints ?? [])) out.other.push('The candle or background colouring changed.')

  const said = out.outputsAdded.length + out.outputsRemoved.length + out.settings.length + out.looks.length + out.other.length + (out.script ? 1 : 0)
  if (!said) out.other.push(OTHER_DETAILS)
  return out
}
