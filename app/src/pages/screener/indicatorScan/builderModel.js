// app/src/pages/screener/indicatorScan/builderModel.js
//
// The builder's pure helpers (kept out of the component files so they stay components only).
import { fieldsForInstance } from '../../../components/chart/indicatorRegistry'
import { withParamInputs } from '../../../components/chart/engine/paramInputs'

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

