// One filter, written in two ways. A page of the Journal keeps its filter in its address (`sc_*`, lib/journal-2-0/scope.js), a board keeps its
// own in its settings (board/filters.js). A door from one to the other is translated here, both ways. Pure.
// What they cannot say to each other: a board has no two dates of the member's choice (they become all time), and a page has no "Last 20
// trades" (left out: the page then shows all time, and says so).
import { cleanSymbol } from '../board/filters'
import { scopeFilterCount, scopeFromSearchParams, scopeToSearchParams } from '../../../lib/journal-2-0/scope'
import { rangeDays, rangeOf } from './rangeDays'

const list = v => (Array.isArray(v) ? v : [])
const some = v => (v.length ? v : undefined)
const ours = key => key.startsWith('sc_')
const asSearch = (params) => { const text = params.toString(); return text ? `?${text}` : '' }

/** Whether an address has a page's filter in it, or what is left of one (the account, a version). */
export const carriesFilter = search => [...new URLSearchParams(search).keys()].some(ours)
/** Whether it names tags. A page has one list of tags; a board keeps mistakes and feelings apart. */
export const namesTags = search => new URLSearchParams(search).has('sc_tag')
/** The same address without the filter. Whatever else it asks for stays. */
export const withoutFilter = search => asSearch(new URLSearchParams([...new URLSearchParams(search)].filter(([key]) => !ours(key))))

/** What a board is set to for the filter in an address: every choice of its bar at once, and the ones the address leaves out cleared, so the
 *  board counts what the page counted. Null when the address names no filter. `now`: the board's settings. `feelings`: the account's list of
 *  them; one the board is filtered to already is a feeling too, whichever account it was used in. */
export function askedFilter(search, now = {}, feelings = null) {
  const scope = scopeFromSearchParams(new URLSearchParams(search))
  if (!scopeFilterCount(scope)) return null
  const felt = new Set([...list(feelings), ...list(now.emotions)])
  return {
    range: rangeOf(scope.from, scope.to, now.range),
    side: scope.sides.length === 1 ? scope.sides[0] : undefined,
    symbol: cleanSymbol(scope.symbol) || undefined,
    setups: some(scope.setups),
    mistakes: some(scope.tags.filter(t => !felt.has(t))),
    emotions: some(scope.tags.filter(t => felt.has(t))),
  }
}

/** A board's dates and filter for a page's address, `?sc_…`, or '' when the board shows every trade. `view`: filters.js viewOf. */
export function filterSearch({ range = 'all', scope = null } = {}) {
  const [from, to] = rangeDays(range) || [null, null]
  return asSearch(scopeToSearchParams({
    from, to, symbol: scope?.symbol, sides: list(scope?.sides), setups: list(scope?.setups), tags: [...list(scope?.mistakes), ...list(scope?.emotions)],
  }))
}
