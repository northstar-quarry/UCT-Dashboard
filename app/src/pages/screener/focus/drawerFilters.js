// Plain data and rules for the Filters drawer and the empty state's "remove one" pills.
import { compactDigits, focusChipLabel, logicWords } from './plainWords'
import { bareDef } from './bareDef'
import { piecesOf, savedOf } from './ownRules'

// Owner decision 2 (2026-10-14): these come first, in this order. Keys are the screener
// meta's (api/services/screener/filters.py); a key the meta does not send is skipped.
export const COMMON_FILTERS = ['price', 'market_cap', 'rs_rank', 'avg_volume_30d', 'sector']

// An enum with more choices than this is a select with a narrowing box, not a wall of buttons.
export const BUTTONS_MAX = 12
export const choicesOf = f => (f.presets || []).filter(p => p.label !== 'Any')
export const isLongEnum = f => f?.type === 'enum' && choicesOf(f).length > BUTTONS_MAX

// At most this many "remove → N matches" pills; their counts go out as one batch request.
export const MAX_DROP_PILLS = 8
export const LOGIC_ID = '__logic'
const POOL_KEYS = new Set(['universe', 'list'])

// An active filter as what can be taken off it: itself, or each rule in the member's own words that it carries.
// [{ id, key, label, left: what the filter is without it, or null }]
export function filterPieces(key, v, def) {
  const pieces = key === 'scan' ? piecesOf(v) : []
  const about = def || bareDef(key)
  if (!pieces.length) return [{ id: key, key, label: compactDigits(focusChipLabel(about, v) || about.label), left: null }]
  const named = savedOf(v).map(h => def?.scans?.find(s => s.def_hash === h)?.name).filter(Boolean).join(' and ')
  return pieces.map(({ id, name, left }) => {
    const { key: _key, ...rest } = left || {}
    return { id: `scan ${id}`, key, label: name || (named ? `My Scans: ${named}` : 'My Scans'), left: left ? rest : null }
  })
}

// One pill per active filter (the universe/list pool is the place being searched, not a
// filter), each carrying the spec the screen would run with that one filter removed.
export function dropOptions(spec, meta, withLogic) {
  const filters = spec?.filters || []
  const defs = Object.fromEntries((meta?.filters || []).map(f => [f.key, f]))
  const out = []
  for (const { key, ...v } of filters) {
    if (POOL_KEYS.has(key)) continue
    for (const p of filterPieces(key, v, defs[key])) {
      out.push({ ...p, spec: { ...spec, filters: filters.flatMap(f => (f.key !== key ? [f] : p.left ? [{ key, ...p.left }] : [])) } })
    }
  }
  if (withLogic && spec?.logic) {
    const { logic, ...rest } = spec
    out.push({ id: LOGIC_ID, label: logicWords(logic), spec: rest })
  }
  return out
}
