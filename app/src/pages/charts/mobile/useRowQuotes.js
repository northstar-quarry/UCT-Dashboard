// A list's rows' live price and day change, for the rows on screen only (top-tier audit #9: search results with
// price and % change).
//
// ⭐ The REST quote store only (hooks/livePriceStore): registering a symbol puts it in the shared poll and polls at
// once when it is new, and a symbol some other surface already polls or streams answers from the store in the same
// frame. The streaming pool (priceStreamManager) is NOT touched: a result list changes with every keystroke, and
// re-forming the stream's subscriptions that often would cost the chart's own live ticks.
// The set registered follows the rows after a short settle (SETTLE_MS), so typing does not register a set per key.
import { useCallback, useEffect, useReducer, useState } from 'react'
import { registerTickers, subscribe } from '../../../hooks/livePriceStore'
import { readLiveQuote } from '../../../lib/liveQuote'

export const SETTLE_MS = 200
export const MAX_ROWS = 30
const NOT_QUOTED = /^(\$IDX:|ECON:)/

export function quotableTickers(tickers) {
  const out = []
  const seen = new Set()
  for (const t of tickers || []) {
    const s = String(t || '').toUpperCase()
    if (!s || seen.has(s) || NOT_QUOTED.test(s)) continue
    seen.add(s)
    out.push(s)
    if (out.length >= MAX_ROWS) break
  }
  return out
}

/** `(sym) => quote | null` for `tickers` (the rows on screen). Re-renders its host when the store publishes. */
export default function useRowQuotes(tickers) {
  const key = quotableTickers(tickers).join(',')
  const [settled, setSettled] = useState(key)
  useEffect(() => {
    if (key === settled) return undefined
    const t = setTimeout(() => setSettled(key), SETTLE_MS)
    return () => clearTimeout(t)
  }, [key, settled])
  const [tick, bump] = useReducer((x) => x + 1, 0)
  useEffect(() => {
    if (!settled) return undefined
    const unregister = registerTickers(settled.split(','))
    const off = subscribe(bump)
    return () => { off(); unregister() }
  }, [settled])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `tick` is the store's publish: read again
  return useCallback((sym) => readLiveQuote(String(sym || '').toUpperCase()), [tick])
}
