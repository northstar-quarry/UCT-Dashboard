// What an options widget knows: which stocks it is about, the answer to what it asks, and what a press on a row does.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import useSWR from 'swr'
import { sectionFetcher } from '../../../../components/research/sections/sectionFetch'
import { useWorkspace } from '../../../charts/WorkspaceContext'
import { askScan } from '../../hooks/useScreenerScan'
import { listAsked } from '../analysis/asks'
import { useBus, useScreenerBoard } from '../screenBus'
import { EVERY, LIST, MOST_STOCKS, NAMED, STOCK, sayStocks, scopeOf, stocksIn } from './asks'

// The day's open interest is worked out once, when it is first asked for; until then the server says so, and is asked again.
export const COMPUTING_MS = 5000
const ONCE = { revalidateOnFocus: false, keepPreviousData: true }

/** `url` answered: { data, late: it is of the question before, error, retry }. Null asks nothing. */
export function useOptionAnswer(url) {
  // A number, not one function of the answer kept for good: SWR asks that once, before there is an answer, and never again.
  const [computing, setComputing] = useState(false)
  const { data, error, isLoading, mutate } = useSWR(url, sectionFetcher, { ...ONCE, refreshInterval: computing ? COMPUTING_MS : 0 })
  if (computing !== (data?.status === 'computing')) setComputing(!computing)
  return { data: url ? data : undefined, late: isLoading && !!data, error: url ? error : null, retry: () => mutate() }
}

const askTickers = async ([, text]) => (await askScan({ ...JSON.parse(text), columns: ['ticker'], limit: MOST_STOCKS })).rows?.map(r => r.ticker) || []

/** The stocks a widget is about: { of, symbols (null: every stock's), stock, name (of the list, or the named ones), why (it cannot
 *  say yet) }. why: 'stock' none is on this color, 'list' no Results list is, 'empty' the list has no stock in it, 'none' none is
 *  named yet, 'wait', 'failed'. */
export function useScope(type, color, opts) {
  const { bus } = useScreenerBoard()
  const { groupSyms } = useWorkspace()
  const of = scopeOf(type, opts), stock = groupSyms?.[color] || null
  const listId = useBus(bus, b => b.lead(color)), list = useBus(bus, b => b.get(listId)), parts = useBus(bus, b => b.parts(listId))
  const spec = of === LIST ? list?.spec : null
  const asked = useMemo(() => (spec ? JSON.stringify(listAsked(spec, parts, null)) : null), [spec, parts])
  const { data, error, mutate } = useSWR(asked && ['option-stocks', asked], askTickers, { revalidateOnFocus: false })
  if (of === EVERY) return { of, symbols: null, stock, why: null }
  if (of === STOCK) return { of, symbols: stock ? [stock] : null, stock, why: stock ? null : 'stock' }
  if (of === NAMED) { const all = stocksIn(opts?.stocks); return { of, symbols: all.length ? all : null, stock, name: sayStocks(all), why: all.length ? null : 'none' } }
  const why = !list ? 'list' : error ? 'failed' : !data ? 'wait' : data.length ? null : 'empty'
  return { of, symbols: why ? null : data, stock, name: list?.screenName || null, why, again: () => mutate() }
}

/** What a press on a row does: its stock goes on the color (the chart, the news), and its contract on the card there. */
export function useChoose(color) {
  const { bus } = useScreenerBoard()
  const { groupSyms, setGroupSym } = useWorkspace()
  const stock = groupSyms?.[color] || null
  const kept = useBus(bus, b => b.picked(color))
  const contract = kept && kept.underlying === stock ? kept : null
  const choose = useCallback(row => {
    bus.pick(color, row.contract ? row : null)
    setGroupSym(color, row.underlying)
  }, [bus, color, setGroupSym])
  return { stock, contract, choose }
}

/** The first list on a color puts its stock there when it opens and whenever it asks something else, as a Results list does,
 *  so what the chart shows is always a row of it. A stock (or contract) that is in the answer stays. `asked`: what it asks,
 *  whatever the order; null: this one never leads. `rows`: null until they are that question's own. */
export function useLead(color, asked, rows, { stock, contract, choose }) {
  const { bus } = useScreenerBoard(), id = useId(), done = useRef(null), may = asked != null
  useEffect(() => (may ? bus.join(color, id) : undefined), [bus, color, id, may])
  useEffect(() => {
    if (!may || !rows?.length || done.current === asked || bus.leader(color) !== id) return
    done.current = asked
    if (rows.some(r => (r.contract ? r.contract === contract?.contract : r.underlying === stock))) return
    choose(rows.find(r => r.underlying === stock) || rows[0])
  }, [bus, color, id, may, asked, rows, stock, contract, choose])
}
/** What a list asks whatever its order, for `useLead`. */
export const askedOf = url => url?.replace(/([?&])(sort|order)=[^&]*/g, '$1') ?? null
