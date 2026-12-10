// A board's filter bar: what the member chose (kept in the workspace settings, so it survives a
// reload) and what that asks of the engine. Pure.
import { DEFAULT_RANGE, RANGE_KEYS } from './widgetRegistry'

export const SIDES = Object.freeze([['all', 'All sides'], ['Long', 'Long'], ['Short', 'Short']])
// settings key -> the engine's scope key, for the three lists a member ticks.
export const LISTS = Object.freeze([
  { key: 'setups', scope: 'setups', field: 'setup', label: 'Setup', all: 'All setups' },
  { key: 'mistakes', scope: 'mistakes', field: 'mistake', label: 'Mistake', all: 'Any mistake' },
  { key: 'emotions', scope: 'emotions', field: 'emotion', label: 'Feeling', all: 'Any feeling' },
])
const texts = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && x) : [])
export const cleanSymbol = v => String(v || '').trim().toUpperCase().replace(/[^A-Z0-9.-]/g, '').slice(0, 12)

// The view every widget on the board follows: `{ range, accountId, scope }`.
export function viewOf(settings, accountId = null) {
  const st = settings || {}
  const scope = {}
  if (st.side === 'Long' || st.side === 'Short') scope.sides = [st.side]
  for (const l of LISTS) { const v = texts(st[l.key]); if (v.length) scope[l.scope] = v }
  const sym = cleanSymbol(st.symbol)
  if (sym) scope.symbol = sym
  return {
    range: RANGE_KEYS.includes(st.range) ? st.range : DEFAULT_RANGE,
    accountId: typeof accountId === 'string' && accountId ? accountId : null,
    scope: Object.keys(scope).length ? scope : null,
  }
}
export const filterCount = settings => { const v = viewOf(settings); return v.scope ? Object.keys(v.scope).length : 0 }
// Ticking a value in one of the lists: on when it was off, off when it was on. An empty list is stored as absent.
export function toggled(list, value) {
  const cur = texts(list)
  const next = cur.includes(value) ? cur.filter(x => x !== value) : [...cur, value]
  return next.length ? next : undefined
}
export const CLEARED = Object.freeze({ side: undefined, setups: undefined, mistakes: undefined, emotions: undefined, symbol: undefined })
