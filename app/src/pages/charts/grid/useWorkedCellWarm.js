// app/src/pages/charts/grid/useWorkedCellWarm.js: the other timeframes of the grid cell being worked in.
//
// ⭐ (2026-12-10, a market-hours sweep: grid timeframe presses inside 60 ms 3 of 6 on two charts, 2 of 6 on four, 0 of 6 on
// eight; every late one waited on its own server read, 120-370 ms) A chart on the board asks for a settled symbol's other
// timeframes 300 ms after it settles (ChartWidget TF_DWELL_MS); a grid cell had only the grid's own warm, which names
// every cell at every timeframe at once (64 asks on eight charts, two at a time), so the pressed one was rarely in yet.
// This is the board's step for ONE cell: the one the pointer or the keyboard is in (the grid's active cell).
//   * once that cell SHOWS its symbol and has rested WORKED_CELL_REST_MS: its other timeframes, the member's habitual next
//     ones first, the copy on this computer before the server; only a timeframe with no copy a chart may paint is asked
//     (data/barStore/prefetch `edge: 'tail'`: the chart's own page, which the edge shares), behind every shown chart's reads
//   * at most 7 asks a visit; asked again only after the store's own cooldown (its `cooldownMs`)
//   * the pointer leaving the cell, or its ticker changing, drops what has not been answered; a timeframe press drops nothing
//   * a hidden page asks nothing
//   * (2026-12-14) ...and, in a running session, those intraday timeframes' `since=` tails, once per bucket roll
//     (data/barStore/prefetch `keepTails`): a copy on this computer behind the forming bucket held the press for its own
//     read (the live sweep's grid presses, 107-901 ms, `empty+behind+unanswered`). Released when the cell, its ticker or its
//     timeframe changes.
// It is a warm: nothing on screen reads it until a press, and then through the store, as any press does.
import { useEffect, useRef } from 'react'
import { prefetchAllTimeframes, keepTails } from '../../../utils/barsWarm'
import { whenFirstChartPainted } from '../../../lib/firstChartPaint'
import { isAppVisible, onDeskHiddenChange } from '../../../lib/deskVisibility'
import { BARSTORE } from '../../../components/chart/barStoreSwitch'
import { TF_ORDER } from '../../../components/chart/keyboardShortcuts'
import { fetchTf } from '../../../components/chart/timeframes'
import { habitualTfs } from '../../../components/chart/tfHabit'

/** How long the cell rests before its other timeframes are read: the board's own (ChartWidget TF_DWELL_MS). */
export const WORKED_CELL_REST_MS = 300
/** A cell still waiting for its symbol is looked at again each rest, this many times (12 s), then left. */
const LOOKS = 40

/** @param {{cell: {id: string, sym: string|null, tf: string}|undefined, shownRef: {current: object},
 *           extRef: {current: boolean}, enabled: boolean}} o   `shownRef`: cell id -> the symbol its chart shows */
export default function useWorkedCellWarm({ cell, shownRef, extRef, enabled }) {
  const id = cell?.id ?? null
  const sym = cell?.sym || null
  const tf = cell?.tf ?? null
  const on = !!(enabled && BARSTORE && id && sym)

  // the VISIT's signal: this cell on this symbol (a timeframe press is the same visit)
  const visitRef = useRef(null)
  useEffect(() => {
    if (!on) return undefined
    const ctl = new AbortController()
    visitRef.current = ctl
    return () => { ctl.abort(); if (visitRef.current === ctl) visitRef.current = null }
  }, [on, id, sym])

  useEffect(() => {
    if (!on) return undefined
    let alive = true
    let timer = null
    let offPaint = null
    // the tails kept for this cell, symbol and timeframe (keepTails): released with this effect
    const keepCtl = typeof AbortController === 'function' ? new AbortController() : null
    const go = (left) => {
      timer = null
      if (!isAppVisible()) return                        // (asked when it is shown again, below)
      if (shownRef.current?.[id] !== sym) { if (left > 0) timer = setTimeout(() => go(left - 1), WORKED_CELL_REST_MS); return }
      offPaint = whenFirstChartPainted(() => {
        const signal = visitRef.current?.signal
        if (!alive || !signal || signal.aborted || !isAppVisible()) return
        const first = habitualTfs(tf, { k: 2, available: TF_ORDER })
        const tfs = [...new Set([...first, ...TF_ORDER].map((c) => String(fetchTf(c))))].filter((c) => c !== String(fetchTf(tf)))
        try { prefetchAllTimeframes(sym, { tfs, showExtended: !!extRef.current, edge: 'tail', signal }) } catch { /* a warm never breaks the grid */ }
        const intra = tfs.filter((c) => !['D', 'W', 'M'].includes(c))
        if (intra.length && keepCtl && !keepCtl.signal.aborted) keepTails(sym, intra, { showExtended: !!extRef.current, signal: keepCtl.signal })
      })
    }
    const arm = () => {
      if (timer != null) clearTimeout(timer)
      offPaint?.(); offPaint = null
      timer = setTimeout(() => go(LOOKS), WORKED_CELL_REST_MS)
    }
    const onShown = () => { if (isAppVisible()) arm() }
    arm()
    const offDesk = onDeskHiddenChange(onShown)
    document.addEventListener('visibilitychange', onShown)
    return () => {
      alive = false
      keepCtl?.abort()
      if (timer != null) clearTimeout(timer)
      offPaint?.()
      offDesk()
      document.removeEventListener('visibilitychange', onShown)
    }
  }, [on, id, sym, tf, shownRef, extRef])
}
