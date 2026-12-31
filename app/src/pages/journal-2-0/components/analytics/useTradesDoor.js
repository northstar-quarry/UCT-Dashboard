/**
 * From a row of a table to the trades it counts. `open(only)` shows them on the Trades page: this page's filter with `only` added to it,
 * `{ setups: ['VCP'] }`, `{ symbol: 'NVDA' }` or `{ sides: ['Long'] }`. Only for what the Journal's filter can say: a row it cannot say
 * (an hour, a feeling) has no door. `all`: the address of all the trades counted here, for a link.
 *
 *   - A page keeps its filter in its address, so the whole of it goes along there, in one write. The account does not: it is the chosen one
 *     on every page. The board that opens takes the filter over (lib/filterAddress.js).
 *   - On a board the filter is the boards' own and is set there. The address then names none: a board clears what an address leaves out.
 */
import { useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { scopeToSearchParams } from '../../../../lib/journal-2-0/scope'
import useScope from '../../hooks/useScope'

const CLOSED = '/journal/trades?seg=closed'
function addressOf(scope, only) {
  const filter = scopeToSearchParams({ ...scope, acct: null, ...only }).toString()
  return filter ? `${CLOSED}&${filter}` : CLOSED
}

export default function useTradesDoor() {
  const { scope, setFacet, onBoard } = useScope()
  const navigate = useNavigate()
  const open = useCallback((only) => {
    if (onBoard) for (const [facet, value] of Object.entries(only)) setFacet(facet, value)
    navigate(onBoard ? CLOSED : addressOf(scope, only))
  }, [scope, setFacet, onBoard, navigate])
  return { open, all: onBoard ? CLOSED : addressOf(scope) }
}
