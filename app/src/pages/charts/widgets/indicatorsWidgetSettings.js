// app/src/pages/charts/widgets/indicatorsWidgetSettings.js
//
// ⭐ (2026-12-29) AN INDICATOR'S SETTINGS ON THE BOARD: the pure half. A My Indicators widget showed every indicator at
// its own defaults, so a 50-day version of a member's 20-day average needed a second saved indicator. The widget keeps
// settings per indicator, for all of its values and its table together: `opts.params`, `{def id: {setting: value}}`.
// (`opts.settings` is the widget's look.)
//
// ⛔ ONE ENGINE. Nothing here computes: the settings go with the requests the widget already makes (the columns' own
// `settings`, the table's `params`), and the server runs the indicator at them as it does for a screener column. The
// fields and the defaults are the scan settings form's (`indicatorScan/builderModel.js` settingsModel).
import { settingsModel, scanDefinition } from '../../screener/indicatorScan/builderModel'
import { isDefId, tablesOf } from './indicatorTablesModel'
import { keysOf } from './indicatorsWidgetModel'

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x)
const plain = (v) => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))

/** The saved indicator an output's key belongs to, or null (a UCT indicator has no settings here). */
export function defIdOfKey(key) {
  const m = /^ind:(u_[0-9a-f]{12})\./.exec(typeof key === 'string' ? key : '')
  return m ? m[1] : null
}

/** The indicators this widget shows, by value or by table. */
const shownIds = (opts) => new Set([...keysOf(opts).map(defIdOfKey).filter(Boolean), ...tablesOf(opts)])

/** `{def id: {setting: value}}` for the indicators shown: well-formed entries only. */
export function paramsOf(opts) {
  const raw = isObj(opts) && isObj(opts.params) ? opts.params : {}
  const out = {}
  for (const id of shownIds(opts)) {
    if (!isDefId(id) || !Object.hasOwn(raw, id) || !isObj(raw[id])) continue
    const p = Object.fromEntries(Object.entries(raw[id]).filter(([, v]) => plain(v)))
    if (Object.keys(p).length) out[id] = p
  }
  return out
}

/** `opts` holding `params` as they stand: only what is shown, and no empty `params` left behind. */
function withAll(opts, params) {
  const rest = { ...(opts || {}) }
  delete rest.params
  const kept = paramsOf({ ...rest, params })
  return Object.keys(kept).length ? { ...rest, params: kept } : rest
}

/** `opts` with the indicator `defId` at `values`; a value equal to the indicator's own default is not kept. */
export function withParams(opts, defId, values, def) {
  const own = settingsModel(def, {}).values
  const changed = Object.fromEntries(Object.entries(isObj(values) ? values : {}).filter(([k, v]) => plain(v) && v !== own[k]))
  return withAll(opts, { ...paramsOf(opts), [defId]: changed })
}

/** `opts` without the settings of indicators it no longer shows (the same object when there are none to drop). */
export function pruned(opts) {
  const held = isObj(opts) && isObj(opts.params) ? Object.keys(opts.params) : []
  const kept = paramsOf(opts)
  return held.every((id) => Object.hasOwn(kept, id)) ? opts : withAll(opts, kept)
}

/** What the columns request carries for them: `{settings: {output key: params}}`, or null with none. */
export function columnsExtra(keys, params) {
  const settings = {}
  for (const k of keys || []) { const p = params[defIdOfKey(k)]; if (p) settings[k] = p }
  return Object.keys(settings).length ? { settings } : null
}

/** The scan-facing definitions of the member's saved indicators that have a setting to change, by id. */
export function settableDefs(rows) {
  const out = {}
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !isDefId(r.def_id) || !r.definition) continue
    const def = scanDefinition(r.definition)
    if (settingsModel(def, {}).fields.length) out[r.def_id] = def
  }
  return out
}

/** The changed settings in words ("Length 50, Source close"), '' with none: a value at other settings says so. */
export function paramsText(def, params) {
  if (!def || !params) return ''
  const words = (f, v) => {
    if (f.type === 'toggle') return (f.numeric ? Number(v) === 1 : v !== false) ? 'on' : 'off'
    const opt = (f.options || []).find(([o]) => String(o) === String(v))
    return String(opt ? opt[1] : v)
  }
  return settingsModel(def, params).fields.filter((f) => Object.hasOwn(params, f.key)).map((f) => `${f.label} ${words(f, params[f.key])}`).join(', ')
}
