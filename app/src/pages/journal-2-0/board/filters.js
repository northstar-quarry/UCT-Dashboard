// A board's filter bar: what the member chose (kept in the workspace settings, so it survives a
// reload) and what that asks of the engine. Pure.
import { DEFAULT_RANGE, isRange } from './widgetRegistry'
import tagWords from '../lib/tagWords'

export const SIDES = Object.freeze([['all', 'All sides'], ['Long', 'Long'], ['Short', 'Short']])
// settings key -> the engine's scope key, for the three lists a member ticks. `words`: how one of its values is written
// (a mistake and a feeling are tags, "early_exit"; a setup is the member's own name for it).
const asWritten = v => v
export const LISTS = Object.freeze([
  { key: 'setups', scope: 'setups', field: 'setup', label: 'Setup', all: 'All setups', words: asWritten },
  { key: 'mistakes', scope: 'mistakes', field: 'mistake', label: 'Mistake', all: 'Any mistake', words: tagWords },
  { key: 'emotions', scope: 'emotions', field: 'emotion', label: 'Feeling', all: 'Any feeling', words: tagWords },
])
const texts = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && x) : [])
/** A symbol as it can be stored: a future (/ES, ES=F, NQ1!), a pair (BTC/USD) or a share class (BRK B) has a sign in it, and a board looks
 *  for exactly this. */
export const SYMBOL_MOST = 20
export const cleanSymbol = v => String(v || '').trim().toUpperCase().replace(/[^A-Z0-9.\-/=^:!_ ]/g, '').slice(0, SYMBOL_MOST)

// The view every widget on the board follows: `{ range, accountId, scope }`.
export function viewOf(settings, accountId = null) {
  const st = settings || {}
  const scope = {}
  if (st.side === 'Long' || st.side === 'Short') scope.sides = [st.side]
  for (const l of LISTS) { const v = texts(st[l.key]); if (v.length) scope[l.scope] = v }
  const sym = cleanSymbol(st.symbol)
  if (sym) scope.symbol = sym
  return {
    range: isRange(st.range) ? st.range : DEFAULT_RANGE,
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
// What the board is narrowed to, one entry a value: `{ key, value, label, off }`, `off` being the setting that drops it.
export function chosenFilters(settings) {
  const st = settings || {}
  const out = []
  if (st.side === 'Long' || st.side === 'Short') out.push({ key: 'side', value: st.side, label: st.side, off: ['side', undefined] })
  const sym = cleanSymbol(st.symbol)
  if (sym) out.push({ key: 'symbol', value: sym, label: sym, off: ['symbol', undefined] })
  for (const l of LISTS) for (const v of texts(st[l.key])) out.push({ key: l.key, value: v, label: `${l.label}: ${l.words(v)}`, off: [l.key, toggled(st[l.key], v)] })
  return out
}
