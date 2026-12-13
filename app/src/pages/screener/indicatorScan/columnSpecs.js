// app/src/pages/screener/indicatorScan/columnSpecs.js
//
// ⭐ (2026-12-12, plan item 4 UI) A SCREENER COLUMN AT THE MEMBER'S SETTINGS, AND A YES/NO CONDITION COLUMN.
//
// The kept indicator columns (`IndicatorColumnsPicker`'s `uct.screener.indicatorColumns`, a list of keys) stay as
// they are. Beside them, this browser keeps:
//   settings:   {column key: the member's settings}: the column is computed at them
//               (`POST /api/user-definitions/columns` `settings`)
//   conditions: [{key: 'cond:<id>', def_id, output, test, params}]: yes/no on the newest closed bar, the scan's own
//               answer (`conditions`)
// Both count against the server's 8 indicator columns per table.

export const SPECS_STORAGE_KEY = 'uct.screener.indicatorColumnSpecs'
export const COND_PREFIX = 'cond:'
const COND_KEY = /^cond:[A-Za-z0-9_-]{1,40}$/
const MAX_CONDITIONS = 8

export const EMPTY_SPECS = Object.freeze({ settings: Object.freeze({}), conditions: Object.freeze([]) })

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x)

function cleanParams(p) {
  if (!isObj(p)) return {}
  const out = {}
  for (const [k, v] of Object.entries(p)) {
    if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v
  }
  return out
}

/** A stored value as specs: only well-formed entries survive (a hand-edited store never reaches the server). */
export function cleanSpecs(raw) {
  if (!isObj(raw)) return EMPTY_SPECS
  const settings = {}
  for (const [k, v] of Object.entries(isObj(raw.settings) ? raw.settings : {})) {
    const p = cleanParams(v)
    if (k.startsWith('ind:') && Object.keys(p).length) settings[k] = p
  }
  const conditions = []
  const seen = new Set()
  for (const c of Array.isArray(raw.conditions) ? raw.conditions : []) {
    if (!isObj(c) || !COND_KEY.test(String(c.key)) || seen.has(c.key)) continue
    if (typeof c.def_id !== 'string' || !c.def_id || typeof c.output !== 'string' || !c.output || !isObj(c.test)) continue
    seen.add(c.key)
    conditions.push({ key: c.key, def_id: c.def_id, output: c.output, test: c.test, params: cleanParams(c.params),
      ...(typeof c.label === 'string' ? { label: c.label.slice(0, 120) } : {}) })
    if (conditions.length >= MAX_CONDITIONS) break
  }
  return { settings, conditions }
}

export function readIndicatorColumnSpecs(storage = globalThis.localStorage) {
  try {
    return cleanSpecs(JSON.parse((storage && storage.getItem(SPECS_STORAGE_KEY)) || 'null'))
  } catch {
    return EMPTY_SPECS
  }
}

export function writeIndicatorColumnSpecs(specs, storage = globalThis.localStorage) {
  try { storage && storage.setItem(SPECS_STORAGE_KEY, JSON.stringify(cleanSpecs(specs))) } catch { /* private mode */ }
}

/** `specs` with the value column `key` at `params` (none: the author's defaults, the entry is dropped). */
export function withColumnSettings(specs, key, params) {
  const s = cleanSpecs(specs)
  const settings = { ...s.settings }
  const p = cleanParams(params)
  if (Object.keys(p).length) settings[key] = p
  else delete settings[key]
  return { ...s, settings }
}

let _n = 0
/** A new condition column's key. */
export function newConditionKey() {
  _n += 1
  return `${COND_PREFIX}${Date.now().toString(36)}${_n}`
}

/** `specs` with one more condition column (the same rule at the same settings is not added twice). */
export function withConditionColumn(specs, { def_id: defId, output, test, params, label }) {
  const s = cleanSpecs(specs)
  const same = s.conditions.find((c) => c.def_id === defId && c.output === output
    && JSON.stringify(c.test) === JSON.stringify(test) && JSON.stringify(c.params) === JSON.stringify(cleanParams(params)))
  if (same) return s
  return cleanSpecs({ ...s, conditions: [...s.conditions, { key: newConditionKey(), def_id: defId, output, test, params, label }] })
}

export function withoutConditionColumn(specs, key) {
  const s = cleanSpecs(specs)
  return { ...s, conditions: s.conditions.filter((c) => c.key !== key) }
}

/** What the columns request carries beside `keys`: settings for the kept keys only, and the conditions. */
export function columnsRequestExtra(specs, keys) {
  const s = cleanSpecs(specs)
  const settings = {}
  for (const k of keys || []) if (s.settings[k]) settings[k] = s.settings[k]
  const conditions = s.conditions.map(({ key, def_id: defId, output, test, params }) => ({
    key, def_id: defId, output, test, ...(Object.keys(params || {}).length ? { params } : {}) }))
  return {
    ...(Object.keys(settings).length ? { settings } : {}),
    ...(conditions.length ? { conditions } : {}),
  }
}
