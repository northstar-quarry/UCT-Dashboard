/**
 * From a row of a table to the trades it counts. `toTrades(only)` is what its number does when it is pressed: they are shown on the Trades
 * page, this page's filter with `only` added to it, `{ setups: ['VCP'] }`, `{ symbol: 'NVDA' }` or `{ sides: ['Long'] }`. Only for what the
 * Journal's filter can say: a row it cannot say (an hour, a feeling) has no door. `all`: the address of all the trades counted here, for a link.
 *
 *   - The whole filter goes along in the address, in one write, and the board that opens takes it over (lib/filterAddress.js). The account does
 *     not: it is the chosen one on every page.
 *   - A page finds a symbol by its first letters; a board wants it whole. `counted`, the page's results by symbol, says which one the letters
 *     found. A page takes a trade with a mistake OR a feeling that is ticked; a board wants both. Where the letters found several symbols, or
 *     both kinds are ticked, no board holds what the number counts: undefined, and the number stands plain.
 *   - A board on "Last 20 trades" keeps its dates, which no address can say: the filter is set there and the address names none.
 */
import { useCallback, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { scopeToSearchParams } from '../../../../lib/journal-2-0/scope'
import useJ2Settings from '../../hooks/useJ2Settings'
import useScope from '../../hooks/useScope'
import { EVERYTHING, inDays } from '../../lib/filterAddress'

const CLOSED = '/journal/trades?seg=closed'
const addressOf = (scope) => `${CLOSED}&${scopeToSearchParams({ ...scope, acct: null, exact: true }).toString() || EVERYTHING}`
/** Every closed trade of the account, whatever dates and filter the boards are on. */
export const EVERY_CLOSED_TRADE = addressOf({})

/** The one symbol a filter stands for: null without a filter, undefined while its letters are the beginning of several, or of none known yet. */
function wholeSymbol({ symbol, exact }, counted) {
  if (!symbol || exact) return symbol || null
  const found = new Set((counted || []).map((r) => r.symbol))
  return found.size === 1 ? [...found][0] : undefined
}
/** Whether the ticked tags are all mistakes, or all feelings. */
function oneKind(tags = [], feelings = []) {
  const felt = tags.filter((t) => feelings.includes(t)).length
  return !felt || felt === tags.length
}

export default function useTradesDoor(counted = null) {
  const { scope, setFacet, onBoard } = useScope()
  const { settings } = useJ2Settings()
  const navigate = useNavigate()
  const symbol = wholeSymbol(scope, counted)
  const sayable = onBoard || oneKind(scope.tags, settings?.emotionTags)
  const toTrades = useCallback((only) => {
    if (!sayable || (symbol === undefined && !only.symbol)) return undefined
    return () => {
      const here = inDays(scope)
      if (!here) for (const [facet, value] of Object.entries(only)) setFacet(facet, value)
      navigate(here ? addressOf({ ...here, symbol, ...only }) : CLOSED)
    }
  }, [scope, symbol, sayable, setFacet, navigate])
  // For a link, what no board can say is left out: a longer list, with all of them in it.
  const all = useMemo(() => {
    const here = inDays(scope)
    return here ? addressOf({ ...here, symbol, tags: sayable ? scope.tags : [] }) : CLOSED
  }, [scope, symbol, sayable])
  return { toTrades, all }
}
