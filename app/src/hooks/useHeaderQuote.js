// app/src/hooks/useHeaderQuote.js
//
// ⚡ (2026-12-28, chart-speed sprint, press design B, switch `uct.press.afterPaint`) ONE SYMBOL'S LIVE QUOTE FOR A CHART
// HEADER'S LEAF (ChartDayGain), WITH NO WORK IN A PRESS THAT DOES NOT SHOW. `useRealtimePrices([sym])` answered the same quote
// at three costs inside a press's own task (press-profile 2026-12-28):
//   - a flip or a swap unregistered the hidden layer's ticker from the poll and registered the shown one's, each a rebuild of
//     the page's whole union of tickers (0.2 ms at normal speed, 1.6 ms of an arrow at 3x), although the chart beside this
//     header keeps the same ticker registered throughout (StockChart `useQuietRealtimePrices`, not gated by its layer);
//   - the layer shown re-rendered this leaf in a commit of its own whenever ANY symbol had been published while it was hidden
//     (the second commit of 41 of 50 timeframe presses);
//   - a switched symbol was registered before the paint, and its poll's answer set state in one more commit.
// This hook reads the two stores itself (lib/liveQuote readLiveQuote: the ordinary hook's own merge, the same object while the
// symbol's own entries are the same), so it renders only when THIS symbol's quote moved. Its registration moves after the paint
// (createQuoteWatch).
//
// ⛔ A HIDDEN LAYER IS STILL NOT RE-RENDERED BY A PUBLISH, AND THE SHOW IS STILL NEVER STALE: while its layer is hidden it reads
// the quote it held, and the show reads the store in its own task (forwardWhileShown), so a quote that moved meanwhile is in the
// frame that shows the layer, as before.
//
// Under the SSE pool kill-switch (`uct.ssePool.disabled`), or with the press switch off, it is the ordinary hook.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import useRealtimePrices from './useRealtimePrices'
import { boardHiddenNow, forwardWhileShown, keptCurrentNow, useLayerBoard } from '../components/chart/boardVisibility'
import { pressOn } from '../components/chart/pressSwitches'
import { createQuoteWatch, readLiveQuote } from '../lib/liveQuote'

/** Is `layer` hidden and not kept current: is what it shows held as it stood at the hide? */
const heldNow = (layer) => !!layer && boardHiddenNow(layer) && !keptCurrentNow(layer)

export function useQuietHeaderQuote(sym) {
  const layer = useLayerBoard()
  const [watch] = useState(createQuoteWatch)
  const heldRef = useRef(null)   // { sym, quote }: what this leaf shows while its layer is hidden
  useEffect(() => () => watch.stop(), [watch])
  const subscribe = useCallback((notify) => {
    if (!sym) return () => {}
    const f = forwardWhileShown(layer, notify, undefined, { idle: true })
    const off = watch.subscribe(sym, f.cb)
    return () => { f.stop(); off() }
  }, [sym, layer, watch])
  const get = useCallback(() => {
    if (!sym) return null
    const h = heldRef.current
    return h && h.sym === sym && heldNow(layer) ? h.quote : readLiveQuote(sym)
  }, [sym, layer])
  const quote = useSyncExternalStore(subscribe, get, get)
  if (!heldNow(layer) || heldRef.current?.sym !== sym) heldRef.current = { sym, quote }
  return quote
}
function useOrdinaryHeaderQuote(sym) {
  const { prices } = useRealtimePrices(sym ? [sym] : [])
  return (sym && prices[sym]) || null
}

const POOL_DISABLED = (() => {
  try { return localStorage.getItem('uct.ssePool.disabled') === '1' } catch { return false }
})()

/** `sym`'s merged live quote, or null. Chosen at module load, like every hook fork of the chart (never per render). */
const useHeaderQuote = !POOL_DISABLED && pressOn('afterPaint') ? useQuietHeaderQuote : useOrdinaryHeaderQuote
export default useHeaderQuote
