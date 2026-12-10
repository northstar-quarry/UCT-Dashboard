// app/src/components/chart/useDateWindowWarm.js
//
// ⭐ (review of #2947, H2: charts at any date) AT A DATE ON INTRADAY THE NEXT ROWS' WINDOWS ARE WARMED. A chart the date
// box sent to a past date reads the window ending there (`@to=`, chart/viewWindow), never the plain key the list's warms
// prepare, so without this every switch the double buffer's hidden pane did not prepare waited on a cold window. The
// rows the list names next (neighborFrames scanNeighborsFor), again whenever the list republishes; as replay's warm does
// for its cutoff (prefetch.prefetchReplayTimeframes). Nothing at the present, on D/W/M, or with the bar store off.
// ⚡ (2026-12-09, GO TO A DATE: 62 ms of script inside the date box's Enter) AFTER THE PAINT (utils/afterPaint). The date's
// commit is made in the Enter's key handler, so its passive effects ran in that task, before the chart at the date was
// painted: these asks (a record and a read per row) draw nothing, and the member waited on them. A list republish that
// lands meanwhile joins the one ask still waiting (it reads the neighbours when it runs).
import { useEffect } from 'react'
import { BARSTORE } from './barStoreSwitch'
import { scanNeighborsFor, subscribeScanNeighbors } from './neighborFrames'
import { viewWindowOfDate } from './viewWindow'
import { prefetchViewWindow } from '../../data/barStore/prefetch'
import { afterPaint } from '../../utils/afterPaint'

/**
 * @param {{sym: string|null, tf: string, day: string|null, showExtendedRef?: {current: boolean}}} o  `day`: the date the
 *   member went to ('YYYY-MM-DD'), or null at the present
 */
export function useDateWindowWarm({ sym, tf, day, showExtendedRef = null }) {
  useEffect(() => {
    const vw = BARSTORE && day && sym ? viewWindowOfDate(day, tf) : null
    if (!vw) return undefined
    const warm = () => {
      try { prefetchViewWindow(scanNeighborsFor(sym), tf, vw, { showExtended: showExtendedRef?.current }) } catch { /* a warm only */ }
    }
    let pending = null
    const later = () => {
      if (pending) return
      let ran = false
      const cancel = afterPaint(() => { ran = true; pending = null; warm() })
      if (!ran) pending = cancel   // (a hidden page runs it at once: nothing is left waiting)
    }
    later()
    const c0 = String(sym).toUpperCase()
    const off = subscribeScanNeighbors((c) => { if (c === c0) later() })
    return () => { off(); if (pending) pending() }
  }, [sym, tf, day])   // eslint-disable-line react-hooks/exhaustive-deps -- showExtendedRef is a ref
}
