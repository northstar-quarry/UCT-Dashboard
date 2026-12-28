// app/src/components/chart/DateLoadingNote.jsx
//
// (2026-12-28) A DATE WHOSE BARS ARE STILL COMING SAYS SO. A date jump keeps the chart it leaves on screen until the bars land
// (useBarSnapshotBars, the date hold), and nothing showed that the press was heard until the loading cover, 1.2 s later.
// Mounted while that hold is on, keyed by ticker, timeframe and date: each press counts its own DATE_LOADING_NOTE_MS, and
// a read answered sooner unmounts it unseen, so a quick jump shows the chart and nothing else. The state is here and not
// in StockChart: the note coming up renders this line, never the chart.
import { useEffect, useState } from 'react'

export const DATE_LOADING_NOTE_MS = 200

export default function DateLoadingNote({ className, children }) {
  const [due, setDue] = useState(false)
  useEffect(() => {
    const id = setTimeout(() => setDue(true), DATE_LOADING_NOTE_MS)
    return () => clearTimeout(id)
  }, [])
  return due ? <div className={className} role="status" data-view-date-loading="">{children}</div> : null
}
