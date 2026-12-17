// app/src/components/chart/useRatioPrimary.js — a RATIO as a chart's primary series (`QQQ/SPY`, lib/ratioSymbol).
//
// StockChart's third primary, beside a symbol's own bars and an economic series: the candles come from data/ratio/ratioFeed
// and enter the chart through the `barsOverride` seam; the forming candle enters through the store's own developing-bar
// paint (`_storeDevRef` / `_storeDevPaintRef`), so a tick costs no React render. Every chart type, indicator, drawing and
// setting then works on them as on any bars.
// No ratio: an idle feed, nothing subscribed, every value the neutral one.

import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { getBarStore } from '../../data/barStore'
import { prefetchAllTimeframes } from '../../data/barStore/prefetch'
import { createRatioFeed } from '../../data/ratio/ratioFeed'
import { parseRatio } from '../../lib/ratioSymbol'
import { fullBarsFor } from '../../utils/barsBackfill'
import { viewDevelopingOf } from './useBarSnapshotBars'
import { ratioExtended, ratioSourceFor } from './ratioSource'
import { forwardWhileCurrent, forwardWhileShown, useLayerBoard } from './boardVisibility'

/** The largest size of the newest closes: what a ratio's decimals are read from. */
export function recentPeak(bars, n = 60) {
  let m = 0
  for (let i = Math.max(0, bars.length - n); i < bars.length; i++) { const c = Math.abs(bars[i]?.c); if (c > m && c < Infinity) m = c }
  return m > 0 ? m : NaN
}

/** How long a chart rests on a ratio before its legs' other timeframes are warmed (a list scanned through warms none). */
const REST_MS = 400

const NONE = Object.freeze({ bars: null, forming: null, error: null, missing: null, dev: null })
const noneState = () => NONE
const noSub = () => () => {}


export default function useRatioPrimary(sym, resolvedTf, { showExtended = false, replayCutoff = null, viewWindow = null, warm = false, devRef, devPaintRef }) {
  const ratio = parseRatio(sym)
  const symbol = ratio?.symbol ?? null
  const extended = ratioExtended(ratio, showExtended)
  const windowTo = viewWindow?.to ?? null
  const feed = useMemo(() => {
    if (!symbol || !resolvedTf) return null
    const src = ratioSourceFor(symbol, resolvedTf, { showExtended: extended, replayCutoff, windowTo })
    if (!src) return null
    const frozen = !!replayCutoff || windowTo != null
    return createRatioFeed({
      store: getBarStore(), ratio: src.ratio, keys: src.keys, session: extended ? 'eth' : 'rth', frozen,
      fullDepth: fullBarsFor(resolvedTf) || 0, view: src.view, resample: src.resample,
      developing: (s, base) => viewDevelopingOf(s, base, { spec: src.spec }),
    })
  }, [symbol, resolvedTf, extended, replayCutoff, windowTo])

  const board = useLayerBoard()
  // (the double buffer's hidden chart catches up in idle time, as a symbol's does (data/barStore/useBarSnapshot): the press
  // that shows it then finds the candles of now already drawn)
  const [idleTick, setIdleTick] = useState(0)
  const idleRef = useRef({ seq: 0, done: [] })
  const shownRef = useRef(null)
  const subscribe = useMemo(() => (!feed ? noSub : (cb) => {
    const f = board?.current
      ? forwardWhileCurrent(board, cb, () => cb(), {
        idleNotify: (done) => {
          const tick = ++idleRef.current.seq
          idleRef.current.done.push({ tick, done })
          startTransition(() => setIdleTick(tick))
        },
        sameAsShown: () => shownRef.current === feed.getState(),
      })
      : forwardWhileShown(board, cb, () => cb(), { idle: true })
    const off = feed.subscribe(f.cb)
    return () => { f.stop(); off() }
  }), [feed, board])
  const state = useSyncExternalStore(subscribe, feed ? feed.getState : noneState)
  useLayoutEffect(() => {
    shownRef.current = state
    const q = idleRef.current
    const due = q.done.filter((e) => e.tick <= idleTick)
    if (!due.length) return
    q.done = q.done.filter((e) => e.tick > idleTick)
    for (const e of due) { try { e.done() } catch { /* a report only */ } }
  })

  useEffect(() => {
    if (!feed) return undefined
    const paint = () => {
      devRef.current = feed.getState().dev
      try { devPaintRef.current?.() } catch { /* a paint failure never breaks the feed */ }
    }
    const f = forwardWhileShown(board, paint, paint, { idle: true })
    const off = feed.subscribeDev(f.cb)
    feed.start()
    return () => { f.stop(); off(); feed.stop() }
  }, [feed, board, devRef, devPaintRef])

  // the timeframe presses that may follow: each leg's other timeframes, as the chart of a symbol warms its own
  const painted = !!state.bars
  useEffect(() => {
    if (!warm || !symbol || !painted) return undefined
    const t = setTimeout(() => { for (const leg of parseRatio(symbol).legs) prefetchAllTimeframes(leg) }, REST_MS)
    return () => clearTimeout(t)
  }, [warm, symbol, painted])

  const retry = useCallback(() => feed?.retry(), [feed])
  const loadOlder = useCallback(() => feed?.loadOlder(), [feed])
  // `data` / `error` in the bars route's own shape, for the chart's loading, "no data" and failed-load cards
  const data = useMemo(() => {
    if (!feed) return null
    if (state.error === 'no_data') return { no_data: true, reason: 'ratio_leg', missing: state.missing }
    if (state.error === 'no_overlap') return { no_data: true, reason: 'ratio_overlap' }
    return state.bars ? { bars: state.bars, newest_bar_is_forming: state.forming } : null
  }, [feed, state.bars, state.forming, state.error, state.missing])
  const error = useMemo(() => (state.error === 'failed' ? new Error('ratio leg failed to load') : null), [state.error])
  return { active: !!ratio, ratio, bars: state.bars, pending: !!ratio && !state.bars, data, error, retry, loadOlder, devNow: () => (feed ? feed.getState().dev : null) }
}
