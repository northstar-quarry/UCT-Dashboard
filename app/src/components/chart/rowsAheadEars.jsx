import { useEffect, useRef, useState } from 'react'
import useIdleWhen from '../../hooks/useIdleWhen'
import { askDaily, chartAheadHere, loadChartCode } from './buildAhead'
import { useListPointer, useRowAsk } from './useRowAsk'
// NOT USED HERE, AND IT STAYS. The build puts files in one chunk when the same pages load them. The popup and pane/ReadyChartPane.jsx (by ./buildAhead.js)
// are one chunk, in the Journal's first load; were these ears to load only the second, the two would be split, and that first load 650 bytes larger.
// It fetches nothing more: a page with these ears in it has the popup.
import '../TickerPopup'

const rowUnder = (el) => el.closest?.('[data-opens-chart]')?.dataset.opensChart || null
/** The list's own reads and pictures come first (as the ticker popup's code waits, components/popupAhead.js). */
export const ROWS_AHEAD_AFTER_MS = 3000

/**
 * For a list whose rows open a page with a chart on it: the rows' pointer, heard on the element this stands in (it draws nothing). A row says what its
 * click opens: data-opens-chart="AMD". `name`: the switch (./listPressSwitch.js). A mouse only. Loaded late: pages/journal-2-0/lib/boardChart.js rowsAhead.
 */
export default function RowsAheadEars({ name }) {
  const [on] = useState(() => chartAheadHere(name))
  useIdleWhen(on, loadChartCode, { afterMs: ROWS_AHEAD_AFTER_MS })
  const rows = useRowAsk(askDaily)
  const path = useListPointer(on ? rows : null, rowUnder)
  const at = useRef(null)
  useEffect(() => {
    const list = at.current?.parentElement
    if (!list || !path) return undefined
    const ears = [['pointerdown', path.onPointerDown], ['pointerover', path.onPointerOver], ['pointermove', path.onPointerMove], ['pointerleave', path.onPointerLeave]]
    for (const [type, fn] of ears) list.addEventListener(type, fn, { passive: true })
    return () => { for (const [type, fn] of ears) list.removeEventListener(type, fn) }
  }, [path])
  return <span ref={at} hidden />
}
