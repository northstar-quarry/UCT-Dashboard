// app/src/pages/screener/indicatorScan/builderModel.js
//
// The builder's pure helpers (kept out of the component files so they stay components only).
import { fieldsForInstance } from '../../../components/chart/indicatorRegistry'
import { withParamInputs } from '../../../components/chart/engine/paramInputs'
import { formatIndicatorValue } from '../../watchlist/indicatorColumns'
import { describeTest } from './scanConditions'

/** Pasted tickers: split on spaces and commas, upper-cased, de-duplicated, order kept. */
export function parseSymbols(text) {
  const out = []
  const seen = new Set()
  for (const raw of String(text || '').split(/[\s,;]+/)) {
    const s = raw.trim().toUpperCase()
    if (!s || seen.has(s)) continue
    seen.add(s)
    out.push(s)
  }
  return out
}

/** The scan-facing definition: the stored document with its attached parameters declared, as the chart loads it. */
export function scanDefinition(def) {
  return def && typeof def === 'object' ? withParamInputs(def) : null
}

/** `{fields, values}` for `def` at `values` (the definition's defaults where the member has not set one). */
export function settingsModel(def, values) {
  if (!def) return { fields: [], values: {} }
  const m = fieldsForInstance(def, { inputs: values || {} })
  return { fields: m.inputs.filter((f) => f.type !== 'color'), values: m.values }
}

/** The member's indicators as the builder takes them: one per `def_id`, its outputs in the catalog's order. */
export function indicatorsFrom(catalog, rows) {
  const byDef = new Map()
  for (const c of Array.isArray(catalog) ? catalog : []) {
    if (!c || typeof c.def_id !== 'string' || !c.def_id || typeof c.key !== 'string') continue
    const output = c.key.slice(c.key.lastIndexOf('.') + 1)
    if (!byDef.has(c.def_id)) byDef.set(c.def_id, { defId: c.def_id, name: c.indicator || c.label || c.def_id, outputs: [] })
    byDef.get(c.def_id).outputs.push({ key: output, label: c.output || c.label || output })
  }
  const docs = new Map((Array.isArray(rows) ? rows : []).filter((r) => r && r.def_id).map((r) => [r.def_id, r.definition || null]))
  return [...byDef.values()].map((i) => ({ ...i, definition: docs.get(i.defId) || null }))
}

/**
 * (2026-12-29) The builder's starting point for an indicator handed over from a chart: the shape of a saved scan with
 * one condition on its first output and no rule yet, which is what picking it by hand gives. `null` until the
 * indicators are known, and for one they do not hold.
 */
export function startInitial(defId, indicators) {
  if (typeof defId !== 'string' || !defId || !Array.isArray(indicators)) return null
  const ind = indicators.find((i) => i && i.defId === defId)
  if (!ind || !Array.isArray(ind.outputs) || !ind.outputs.length) return null
  return { def_id: defId, conditions: [{ output: ind.outputs[0].key }] }
}

/**
 * A hit's values in words: `[{label, text}]`, one per output read, named by the output ("RSI 72.40", "Buy signal
 * yes"). `reads` is one entry per condition, `{label, kind}` (`kind` the rule's: a signal reads yes / no). An output
 * read by two conditions is shown once.
 */
export function hitValueParts(values, reads) {
  const out = []
  const seen = new Set()
  ;(Array.isArray(values) ? values : []).forEach((v, i) => {
    const r = (reads && reads[i]) || { label: `Condition ${i + 1}`, kind: null }
    if (!Number.isFinite(v)) return
    const text = r.kind === 'signal' ? (v ? 'yes' : 'no') : formatIndicatorValue(v)
    const key = `${r.label}|${text}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ label: r.label, text })
  })
  return out
}

/** A saved scan's conditions (a row from before several existed reads as its one). */
export function conditionsOf(scan) {
  return Array.isArray(scan.conditions) && scan.conditions.length ? scan.conditions : [{ output: scan.output, test: scan.test }]
}

/** The rule in words: each condition, joined by AND / OR. */
export function describeScan(scan, labelOf) {
  return conditionsOf(scan).map((c) => describeTest(c.output, c.test, labelOf)).join(scan.op === 'or' ? ' OR ' : ' AND ')
}
