// app/src/components/chart/ChartSpokenSummary.jsx
//
// The chart's words for VoiceOver / TalkBack (top-tier audit round 2 §3, Lane A). Mounted by ChartPane inside the
// chart's named region, lazily (it is not in any route's first open). It draws nothing: two visually hidden nodes.
//
//   1. the SUMMARY (chartSummary.js): what a screen-reader member reads when they move into the chart. It is rewritten
//      only when what it describes changes (the symbol, the timeframe, the first or last day on screen), never on a
//      tick: a live 5-minute chart would otherwise rewrite it every bar.
//   2. a polite LIVE line that speaks the new summary once, after a change settles (600 ms after the last range event:
//      a pan or a pinch fires one per frame). On a phone or tablet (one chart on screen) it speaks every change, the
//      first load included; on a desktop board of several charts it speaks only for the chart that holds focus, so six
//      panes loading at once never queue six summaries. It is emptied a few seconds later so browsing does not read
//      the same text twice.
//
// It reads the bars the BarStore already holds and never asks the network for anything. The visible range is the one
// StockChart reports to ChartPane (`viewRangeRef`, kept for the journal capture); ChartPane pokes `apiRef.current.poke()`
// on each range report and each change of the drawn bar count.
//
// ⛔ Never touch StockChart's engine from here: this file reads what the pane already knows.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { peekBars } from '../../data/barStore/prefetch'
import { BARSTORE } from './barStoreSwitch'
import { MQ } from '../../styles/breakpoints'
import { chartSummary } from './chartSummary'

export const SETTLE_MS = 600
export const LIVE_CLEAR_MS = 4000

// The bars the store already holds (no fetch). Only the BarStore is read: it is every chart's bar source in production
// (VITE_BARSTORE=1), and reading a second cache here would be a new bar-cache door (rails/writerCensus). A browser on
// the legacy selector (localStorage uct.barStore = '0') gets no summary.
function heldBars(sym, tf, ext) {
  if (!BARSTORE || !sym || !tf) return null
  try { return peekBars(sym, tf, { showExtended: ext }) || null } catch { return null }
}

function oneChartOnScreen() {
  try { return !!window.matchMedia?.(MQ.touchDown)?.matches } catch { return false }
}

export default function ChartSpokenSummary({ apiRef = null, rangeRef = null, extRef = null, sym, tf, readBars = heldBars }) {
  const [text, setText] = useState('')
  const [spoken, setSpoken] = useState('')
  const nodeRef = useRef(null)
  const keyRef = useRef(null)
  const settleRef = useRef(null)
  const clearRef = useRef(null)
  const propsRef = useRef({ sym, tf })
  propsRef.current = { sym, tf }

  const compute = useCallback(() => {
    settleRef.current = null
    const { sym: s, tf: t } = propsRef.current
    const bars = readBars(s, t, !!extRef?.current)
    const out = chartSummary({ sym: s, tf: t, bars, range: rangeRef?.current ?? null })
    if (!out || out.key === keyRef.current) return
    keyRef.current = out.key
    setText(out.text)
    const region = nodeRef.current?.closest?.('[role="region"]') || nodeRef.current?.parentElement || null
    const focused = !!(region && typeof document !== 'undefined' && region.contains(document.activeElement))
    if (!oneChartOnScreen() && !focused) return
    setSpoken(out.text)
    if (clearRef.current) clearTimeout(clearRef.current)
    clearRef.current = setTimeout(() => { clearRef.current = null; setSpoken('') }, LIVE_CLEAR_MS)
  }, [readBars, rangeRef, extRef])

  const poke = useCallback(() => {
    if (settleRef.current) clearTimeout(settleRef.current)
    settleRef.current = setTimeout(compute, SETTLE_MS)
  }, [compute])

  useLayoutEffect(() => {
    if (!apiRef) return undefined
    apiRef.current = { poke }
    return () => { if (apiRef.current?.poke === poke) apiRef.current = null }
  }, [apiRef, poke])

  // A new symbol or timeframe is a new chart: describe it as soon as its bars settle.
  useEffect(() => { poke() }, [sym, tf, poke])

  useEffect(() => () => {
    if (settleRef.current) clearTimeout(settleRef.current)
    if (clearRef.current) clearTimeout(clearRef.current)
  }, [])

  return (
    <>
      <p ref={nodeRef} className="sr-only" data-testid="chart-summary">{text}</p>
      <p className="sr-only" aria-live="polite" aria-atomic="true" data-testid="chart-summary-live">{spoken}</p>
    </>
  )
}
