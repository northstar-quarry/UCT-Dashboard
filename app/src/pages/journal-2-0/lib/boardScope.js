// One filter bar for a whole board. A piece of the Journal on a board (the trade log, the calendar, the metrics)
// used to keep the filter bar of the page it came from, so one board could say 63 trades in its tiles and 236 in
// the log under them. On a board, `useScope` answers from here instead of from the page's address: the board's range,
// side, setup, mistake, feeling and symbol, in the words the server resolves (filters.parse_filter_query).
import { createContext, useContext, useMemo } from 'react'
import { DEFAULT_PAGE_SIZE, EMPTY_SCOPE, joinMulti } from '../../../lib/journal-2-0/scope'
import { ownDays } from './rangeDays'

/** `{ view: {range, accountId, scope}, set(key, value), clear() }` from the board, or null off a board. */
export const BoardFiltersContext = createContext(null)

const list = v => (Array.isArray(v) ? v : [])

/** The board's view as the Journal's own scope and as query parameters. Pure. */
export function boardScope(view) {
  const s = view?.scope || {}
  const scope = {
    ...EMPTY_SCOPE, acct: view?.accountId || null, symbol: s.symbol || null, ...(s.symbol ? { exact: true } : {}),
    sides: list(s.sides), setups: list(s.setups), tags: [...list(s.mistakes), ...list(s.emotions)], range: view?.range || null,
  }
  const apiParams = {}
  if (scope.acct) apiParams.account_id = String(scope.acct)
  // The server knows a range by its name; two days of the member's own are asked for as a page asks for them.
  const own = ownDays(scope.range)
  if (own?.[0]) apiParams.date_from = own[0]
  if (own?.[1]) apiParams.date_to = own[1]
  if (scope.range && !own) apiParams.range = scope.range
  if (scope.symbol) { apiParams.symbol = scope.symbol; apiParams.symbol_exact = 'true' }
  for (const [key, values] of [['sides', scope.sides], ['setups', scope.setups], ['mistakes', list(s.mistakes)], ['emotions', list(s.emotions)]]) {
    if (values.length) apiParams[key] = joinMulti(values)
  }
  apiParams.limit = DEFAULT_PAGE_SIZE
  apiParams.offset = 0
  return { scope, apiParams }
}

/** What `useScope` returns on a board, or null off one. `range`: a widget's own range, when it has one. */
export function useBoardScope() {
  const ctx = useContext(BoardFiltersContext)
  const key = ctx ? JSON.stringify(ctx.view) : null
  const set = ctx?.set
  const clear = ctx?.clear
  return useMemo(() => {
    if (key === null) return null
    const { scope, apiParams } = boardScope(JSON.parse(key))
    // The board's side is one choice, its setups a list; a tag is a mistake or a feeling, which only the bar can tell apart.
    const setFacet = (facet, value) => {
      if (facet === 'sides') set?.('side', list(value).length === 1 ? value[0] : undefined)
      else if (facet === 'setups') set?.('setups', list(value).length ? value : undefined)
      else if (facet === 'symbol') set?.('symbol', value || undefined)
    }
    const toggleMember = (facet, member) => {
      const cur = list(scope[facet])
      setFacet(facet, cur.includes(member) ? cur.filter(m => m !== member) : [...cur, member])
    }
    const activeCount = (scope.symbol ? 1 : 0) + ['sides', 'setups', 'tags'].filter(f => scope[f].length).length
    return { scope, apiParams, setFacet, toggleMember, clearScope: () => clear?.(), isActive: activeCount > 0, activeCount, onBoard: true }
  }, [key, set, clear])
}
