import { useEffect, useRef, useState } from 'react'
import useIdleWhen from '../../hooks/useIdleWhen'
import { askDaily, chartAheadHere, loadChartCode } from './buildAhead'
import { useListPointer, useRowAsk } from './useRowAsk'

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
