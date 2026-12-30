// app/src/components/chart/DateNote.jsx
//
// (2026-12-30, the goal scorecard GOAL1229N) A CHART SENT TO A DATE IT HAS NO BAR AT SAYS SO, WHEN THE PROOF COMES AFTER THE CHART WAS DRAWN.
// StockChart judged the note only while it rendered, so a proof that came later was never read:
//   * CNS weekly at 6/22/2004 and HFA daily at 12/20/2007: the chart's own re-check was on its way when the date was drawn. Its answer
//     changed no bar, so nothing rendered again, and "Loading history" stayed on the chart for good.
//   * LWACU 60m at 6/23/2023 drew August 2021, BBBB 5m at 8/12/2017 drew October 2011, both without a word: the proof is the symbol's
//     days, and no daily chart was on the board. `ask` fetches them.
// So the note looks for itself until it is proved, for NOTE_LOOKS looks. The state is here: the note coming up renders this line, never
// the chart. Once proved it stays; the parent's key (ticker, timeframe, date, the bar shown) starts a new one.
import { useEffect, useRef, useState } from 'react'

export const NOTE_LOOK_MS = 50
export const NOTE_LOOKS = 200

/**
 * @param {object} p
 * @param {() => boolean} p.proved  is the note true, asked NOW (never from what a render saw)?
 * @param {(() => Promise<any>)|null} [p.ask]  fetches what the proof needs; called once, only when the note is not proved at first
 * @param {any} [p.loading]  what stands there until then (null: nothing)
 */
export default function DateNote({ proved, ask = null, loading = null, className, children }) {
  const [said, setSaid] = useState(false)
  const provedRef = useRef(proved)
  provedRef.current = proved
  const now = said || proved() === true
  useEffect(() => {
    if (now) { setSaid(true); return undefined }
    let left = NOTE_LOOKS
    let id = null
    const stop = () => { if (id != null) clearInterval(id); id = null }
    const look = () => {
      if (id == null) return
      if (provedRef.current() === true) { stop(); setSaid(true) } else if (--left <= 0) stop()
    }
    id = setInterval(look, NOTE_LOOK_MS)
    if (ask) Promise.resolve().then(ask).then(look, look)
    return stop
  }, [now])  // eslint-disable-line react-hooks/exhaustive-deps -- `ask` once per note
  if (now) return <div className={className} role="status" data-view-date-note="">{children}</div>
  return loading ? <div className={className} role="status" data-view-date-loading="">{loading}</div> : null
}
