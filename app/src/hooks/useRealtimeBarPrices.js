import { useEffect, useRef, useState } from 'react'
import * as barsStreamManager from '../lib/barsStreamManager'
import { boardHiddenNow, useLayerBoard } from '../components/chart/boardVisibility'
import { liveUiGate } from '../lib/liveUiGate'
import { liveSoonOn } from '../data/barStore/liveSoonSwitch'

// How recent a Massive bar tick must be (ms) to be trusted over the Finnhub
// price. The Massive bars feed periodically gaps ~15s (upstream/thin symbols);
// beyond this window we fall back to Finnhub, which stays fresh through those
// gaps. Small enough to hand off quickly, large enough to ride normal spacing.
export const BAR_TICK_FRESH_MS = 6000

/**
 * Freshest-wins price merge across the two feeds. Prefer the Massive bar tick
 * only while it's recent (BAR_TICK_FRESH_MS); otherwise use the Finnhub price so
 * a gap in EITHER feed is covered by the other. `bp` = {price, ts} from
 * useRealtimeBarPrices, `rt` = {price, ...} from useRealtimePrices.
 */
export function pickFreshPrice(bp, rt, now = Date.now()) {
  const barFresh = bp && bp.price != null && bp.ts != null && (now - bp.ts) < BAR_TICK_FRESH_MS
  if (barFresh) return bp.price
  if (rt && rt.price != null) return rt.price
  return (bp && bp.price != null) ? bp.price : null   // stale bar is better than nothing
}

/**
 * Live tick-by-tick prices for a list of symbols, sourced from the Massive
 * bars WebSocket (T/A/AM channels) — the SAME reliable feed the chart's
 * developing candle rides. This exists because the Finnhub price SSE
 * (/api/stream/prices) drops/rotates symbols under its tier cap, so many
 * names (e.g. OKTA) go minutes without a tick; the Massive feed does not.
 *
 * Returns { SYM: { price, ts } } where price is the developing 1-min bar's
 * close (= the latest trade). Bounded to the caller's symbol set — subscribing
 * a large universe fans out the bars WS, so pass only what's on screen.
 *
 * Overlay this on top of useRealtimePrices: take `price` from here (fast) and
 * `prev_close` from the REST poll (which the bars feed does not carry).
 */
export default function useRealtimeBarPrices(symbols = [], maxSymbols = 50) {
  // Stable, sorted, deduped subscription key — capped so a user expanding many
  // themes can't fan the bars WS out past one connection's worth of pairs
  // (MAX_BARS_PAIRS). Symbols past the cap keep the REST/Finnhub fallback.
  const key = symbols.length
    ? [...new Set(symbols)].filter(Boolean).sort().slice(0, maxSymbols).join(',')
    : ''
  const [prices, setPrices] = useState({})
  const pricesRef = useRef({})
  // ⭐ (2026-11-27, board keep-alive, layer mode; boardVisibility.js) on a hidden layer board the ticks still land in
  // `pricesRef` (the shared stream stays) but re-render nothing; the show sets what landed, in its own task.
  const layer = useLayerBoard()

  useEffect(() => {
    if (!key) {
      pricesRef.current = {}
      setPrices({})
      return undefined
    }
    const syms = key.split(',')

    // Coalesce a burst of ticks (across many symbols) into one render per frame.
    let rafPending = false
    let missed = false
    const flush = () => {
      rafPending = false
      if (boardHiddenNow(layer)) { missed = true; return }
      setPrices(pricesRef.current)
    }
    // the slow device's deferred flush (below): nothing once this effect is gone (it can come up to seconds later)
    let live = true
    const flushIfLive = () => { if (live) flush(); else rafPending = false }
    const stopVis = layer ? layer.subscribe(() => {
      if (missed && layer.state === 'visible') { missed = false; setPrices(pricesRef.current) }
    }) : null
    let joining = true
    const schedule = () => {
      if (joining) return                    // (shown below, with this effect)
      if (boardHiddenNow(layer)) { missed = true; return }
      if (rafPending) return
      rafPending = true
      // ⚡ (2026-12-15) on a measured slow device the header's re-render joins the live readouts' one input-quiet flush
      // per LIVE_UI_CADENCE_MS (lib/liveUiGate; `pricesRef` takes every tick at once, the flush shows the newest); a fast
      // device renders on the next frame, as before
      if (!(liveUiGate && liveUiGate(flushIfLive))) requestAnimationFrame(flush)
    }

    // Newest bar time seen per symbol: the pooled stream (protocol v2) may deliver a
    // FINAL correction for an already-closed minute after the next one started — an
    // older frame must never roll the live price back.
    const newestT = {}
    const take = (sym, t, c, ts) => {
      if (Number.isFinite(t)) {
        if (newestT[sym] != null && t < newestT[sym]) return
        newestT[sym] = t
      }
      if (c == null || !Number.isFinite(c)) return
      const prev = pricesRef.current[sym]
      if (prev && prev.price === c) return   // no change → skip a render
      pricesRef.current = { ...pricesRef.current, [sym]: { price: c, ts } }
      schedule()
    }
    // ⭐ (2026-12-30: before the open the price in a new chart's header came 0.5-1.1 s after the switch) THE CHART'S OWN PAIRS BRING THE SAME
    // PRICE, and they are on the stream before the press: it is the first word, and what they bring moves it until this pair is on.
    // (`told`: its minute. This pair starts with the last closed minutes: those before it never roll the price back)
    const had = pricesRef.current, soon = liveSoonOn(), told = {}
    const unsubs = syms.map((sym) =>
      barsStreamManager.subscribe(sym, '1', {
        // T ticks update the developing bar's close; A/AM refine it. Either way
        // bar.c is the freshest trade price. (A pure-trade payload, if it ever
        // arrives here, exposes it as trade.p.)
        onBar: (data) => {
          if (data?.bar?.final === true && data.bar.t < told[sym]) return
          take(sym, data?.bar?.t, data?.bar?.c ?? data?.trade?.p, Date.now())
        },
        ...(soon ? { onPrice: (bar, at) => { told[sym] = bar.t; take(sym, null, bar.c, at) } } : {}),
      }),
    )
    joining = false
    if (pricesRef.current !== had) {
      if (boardHiddenNow(layer)) missed = true
      else setPrices(pricesRef.current)
    }

    return () => {
      live = false
      stopVis?.()
      unsubs.forEach((u) => { try { u() } catch { /* already gone */ } })
    }
  }, [key, layer])

  return prices
}
