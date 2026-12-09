// app/src/components/chart/builder/studio/ruleChips.js
//
// ─── ⭐ THE RULE, WRITTEN ABOVE THE CHART AS PLAIN-ENGLISH CHIPS (ruling C, 2026-12-01) ──────
//
// One row: a lead ("Arrow when", "Color when", "Draws"), then one chip per piece of the indicator.
//   · a PLAIN chip names an output ("5-day avg", "Undercut and Rally");
//   · a SETTING chip is a number the member can change in place ("Days back for the lowest low: 10");
//     an output chip that IS one number ("5-day avg") becomes that setting's chip;
//   · a FLIP chip (gold dot) is a choice the tool made for the member: tapping it shows the other
//     readings the door offered (`flips`), with how often each fires on this chart.
// A number a flip already covers ("the lowest low of the last 10 bars") is not repeated as a setting.
//
// Pure: the definition, its read-back outputs, its derived settings and the flips in; chips out.

import { plainOutputName, plainSetting, flipWords, numberSwap } from './plainWords'
import { outputTreeOf } from '../../engine/outputType'
import { printFormula } from '../../engine/ast/pine'
import { collapseExpansions } from '../../engine/ast/callExpansions'
import { derivedRowName } from '../authoring/derivedName'

const LEAD_BY_SHAPE = Object.freeze({ arrowUp: 'Arrow when', arrowDown: 'Arrow when', circle: 'Mark when', square: 'Mark when', flag: 'Flag when', labelUp: 'Label when', labelDown: 'Label when' })

/** The lead word for the rule, from how the indicator draws. */
export function ruleLead(def) {
  const plots = ((def && def.plots) || []).filter((p) => p && !p.hidden)
  const marker = plots.find((p) => p.style === 'markers' && p.marker)
  if (marker) return LEAD_BY_SHAPE[marker.marker.shape] || 'Mark when'
  if (def && (def.paints || def.barColor || def.bgColor || (def.compute && def.compute.paints))) return 'Color when'
  return plots.length ? 'Draws' : ''
}

/** Does the output's label carry this setting's number for the same function ("EMA 5" and "EMA 5 (Close)")? */
function settingOfLabel(label, settings, used) {
  const m = String(label || '').match(/^([A-Za-z%]+)\s*(\d+(?:\.\d+)?)(?:\s*\([^)]*\))?$/)
  if (!m) return null
  const fn = m[1].toLowerCase()
  const n = Number(m[2])
  return settings.find((s) => !used.has(s.id) && s.value === n
    && String(s.caption || '').toLowerCase().startsWith(fn)) || null
}

/**
 * @param {object} p
 * @param {object|null} p.def        the working definition
 * @param {object[]} [p.outputs]     `readback(...).outputs` ({key, name, label, type})
 * @param {object[]} [p.settings]    `derivedSettings.settingsOf(def)`
 * @param {object[]} [p.flips]       the newest build's flips (`assumptionFlips.flipsOf`)
 * @param {string} [p.tf]
 * @returns {{lead: string, chips: {id: string, kind: 'plain'|'setting'|'flip', text: string, value?: number, unit?: string, setting?: object, flip?: object}[]}}
 */
export function ruleChips({ def = null, outputs = [], settings = [], flips = [], tf = 'D', readings = [] } = {}) {
  if (!def) return { lead: '', chips: [], groups: readingGroups([]), unsited: [] }
  const hidden = new Set(((def.plots) || []).filter((p) => p && p.hidden).map((p) => p.key))
  const used = new Set()
  const chips = []
  const list = Array.isArray(settings) ? settings : []
  // flips first decide which numbers they speak for
  const flipChips = []
  const unsited = []
  const built = numbersOfDef(def)
  for (const f of Array.isArray(flips) ? flips : []) {
    const w = flipWords(f)
    if (!w.current) continue
    // ⭐ Design A3: a door flip is shown only where a built node backs it. A flip naming a number the
    // formula does not hold is a claim about code that is not there: dropped, and logged `flip_without_site`.
    const said = (w.current.match(/\d+(?:\.\d+)?/g) || []).map(Number)
    if (said.length && !said.some((n) => built.has(n))) { unsited.push(f.id); continue }
    for (const c of f.choices || []) {
      const swap = numberSwap(w.current, c.label)
      if (!swap) continue
      for (const s of list) if (s.value === swap.from) used.add(s.id)
    }
    flipChips.push({ id: `flip:${f.id}`, kind: 'flip', text: w.current, topic: w.topic, flip: f })
  }
  // outputs: signals first (the thing that fires), then lines
  const outs = (Array.isArray(outputs) ? outputs : []).filter((o) => o && !hidden.has(o.key))
  const signal = outs.filter((o) => o.type === 'condition' || o.type === 'events')
  const lines = outs.filter((o) => !(o.type === 'condition' || o.type === 'events'))
  const indicatorName = def.meta && def.meta.name
  // an output's own words: its label, or, for the first line of several (whose stored label is the INDICATOR's name),
  // the name of its own formula ("EMA 5", not "EMA 5/13/34 Stack")
  const ownName = (o) => {
    // one output IS the indicator: it is called what the card calls it
    if (outs.length === 1 && indicatorName && (o.type === 'condition' || o.type === 'events')) return indicatorName
    // a line that is one average of one source is named by it ("EMA 5"), whatever label it carries
    try {
      const t = outputTreeOf(def, o.key)
      if (t && t.type === 'call' && Array.isArray(t.args) && t.args.length === 2 && t.args[1] && t.args[1].type === 'num'
        && t.args[0] && t.args[0].type === 'series' && /^(ema|sma|wma|hma|rma)$/i.test(t.name)) {
        return `${t.name.toUpperCase()} ${t.args[1].value}${t.args[0].name && t.args[0].name !== 'close' ? ` (${t.args[0].name})` : ''}`
      }
    } catch { /* named as stored */ }
    const label = o.label || o.name || o.key
    const plot = (def.plots || []).find((p) => p && p.key === o.key)
    // a line with no stored label of its own carries the indicator's name (`derivedName.js`)
    if (outs.length > 1 && (label === indicatorName || (plot && !plot.label))) {
      try {
        const tree = outputTreeOf(def, o.key)
        const own = tree ? derivedRowName({ key: o.key, ast: tree }) : null
        if (own && typeof own === 'string') return own
      } catch { /* the stored name stays */ }
    }
    return label
  }
  for (const o of [...signal, ...lines]) {
    const label = ownName(o)
    const s = settingOfLabel(label, list, used)
    const text = plainOutputName(label, { tf })
    // a condition written as several parts reads as several chips ("5-day avg above 13-day avg", "13-day avg above 34-day avg")
    const parts = !s && (o.type === 'condition' || o.type === 'events') ? text.split(/\s+and\s+/).filter(Boolean) : [text]
    // (only a real joint of comparisons: "Undercut and Rally" is one name)
    const compares = (t) => /\b(?:above|below|over|under|crosses|greater|less|rising|falling|at least|at most)\b|[<>]/i.test(t)
    if (parts.length > 1 && parts.length <= 4 && parts.every(compares)) {
      parts.forEach((part, i) => chips.push({ id: `out:${o.key}:${i}`, kind: 'plain', text: part }))
      continue
    }
    if (s) {
      used.add(s.id)
      chips.push({ id: `out:${o.key}`, kind: 'setting', text, value: s.value, unit: plainSetting(s, { tf }).unit, setting: s, name: plainSetting(s, { tf }).name })
    } else {
      chips.push({ id: `out:${o.key}`, kind: 'plain', text })
    }
  }
  chips.push(...flipChips)
  for (const s of list) {
    if (used.has(s.id)) continue
    const p = plainSetting(s, { tf })
    chips.push({ id: `set:${s.id}`, kind: 'setting', text: `${p.name}: ${s.value}${p.unit === 'x' ? 'x' : ''}`, value: s.value, unit: p.unit, setting: s, name: p.name })
  }
  return { lead: ruleLead(def), chips, groups: readingGroups(readings), unsited }
}

/** Every number written in the definition's output trees (literals and bars-back counts). */
function numbersOfDef(def) {
  const out = new Set()
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if ((n.type === 'num' || n.type === 'offset') && typeof n.value === 'number') out.add(n.value)
    for (const a of Array.isArray(n.args) ? n.args : []) walk(a)
  }
  for (const p of (def && def.plots) || []) {
    try { walk(outputTreeOf(def, p && p.key)) } catch { /* an output with no tree holds no number */ }
  }
  return out
}

/** ⭐ Design A: at most this many "Read as" + "Defaults" chips; the rest are "+N more". Limits are never cut. */
export const READING_CHIP_CAP = 6

/**
 * ⭐ DESIGN A (2026-12-05): the read-back chips, grouped. `readings` from `authoring/readings.readingsOf`
 * (derived from the definition, never model text). Read-as chips first, then defaults, at most
 * READING_CHIP_CAP between them; every limit is shown.
 */
export function readingGroups(readings) {
  const list = Array.isArray(readings) ? readings : []
  const chip = (r) => ({ id: `read:${r.uid}`, kind: r.kind, text: r.says, topic: r.topic, pressable: (r.choices || []).length > 0, reading: r })
  const readAs = list.filter((r) => r.kind === 'interpretation').map(chip)
  const defaults = list.filter((r) => r.kind === 'default').map(chip)
  const limits = list.filter((r) => r.kind === 'limit').map(chip)
  const keepRead = readAs.slice(0, READING_CHIP_CAP)
  const keepDefaults = defaults.slice(0, Math.max(0, READING_CHIP_CAP - keepRead.length))
  return { readAs: keepRead, defaults: keepDefaults, limits,
    more: readAs.length + defaults.length - keepRead.length - keepDefaults.length }
}

/** "View code": each output as `label = formula`, in the canonical formula language. [] when none prints. */
export function formulaLines(def) {
  const out = []
  for (const p of (def && def.plots) || []) {
    if (!p || typeof p.key !== 'string') continue
    try {
      const tree = outputTreeOf(def, p.key)
      if (!tree) continue
      const text = printFormula(collapseExpansions(tree))
      if (text) out.push(`${p.label || (def.meta && def.meta.name) || p.key} = ${text}`)
    } catch { /* an output that does not print is left out, never guessed */ }
  }
  return out
}
