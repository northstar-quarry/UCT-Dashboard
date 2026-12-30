// Tools, Compare Symbols and Custom-Period Sort on a Screener board: the Charts page's own two (ChartTools.jsx draws
// them). A sort starts by highlighting days on a chart, then ranks the whole market, its groups, or one list here.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { COMPARE_OPEN_EVENT } from '../../charts/compareGroups'
import useActs from './useActs'

const LIST = 'list:'
const UNREAD = 'That list could not be read, so it was not ranked. Try again.'
export const isoDay = ymd => String(ymd).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3')

/** `needChart()`: true when a chart is on the board, or one was just put there. `listOf(id)`: { name, stocks() }. */
export default function useChartTools({ replay, needChart, setTf, listOf, say }) {
  const [comparing, setComparing] = useState(null) // { intent }: the tab and group it was opened for
  const [arming, setArming] = useState(false) // days are being highlighted on a chart
  const [span, setSpan] = useState(null) // the days highlighted, while the dialog asks how to rank them
  const [ranking, setRanking] = useState(null) // { start, end, group } or { start, end, name, only }
  const asked = useRef(0)
  const compare = (intent = null) => { if (needChart()) setComparing({ intent }) }
  const acts = useActs({ compare })
  useEffect(() => {
    const open = e => acts.compare(e?.detail || null) // "Open the rotation map" on a chart
    window.addEventListener(COMPARE_OPEN_EVENT, open)
    return () => window.removeEventListener(COMPARE_OPEN_EVENT, open)
  }, [acts])
  const arm = () => {
    if (arming) { setArming(false); return }
    if (!needChart()) return
    replay.noPick()
    setSpan(null)
    setArming(true)
  }
  const sort = async (start, end, stopThere, by, tf, mark) => {
    const turn = asked.current += 1
    setSpan(null)
    replay.start(stopThere ? isoDay(end) : null)
    replay.setMark(mark && mark !== 'off' ? { day: isoDay(start), style: mark } : null)
    setTf(tf)
    const list = by?.startsWith(LIST) ? listOf(by.slice(LIST.length)) : null
    if (!list) { setRanking({ start, end, group: by }); return }
    let only = null
    try { only = await list.stocks() } catch { /* said below */ }
    if (turn !== asked.current) return
    if (only?.length) setRanking({ start, end, group: null, only, name: list.name })
    else say(UNREAD)
  }
  const [pickedOn, setPickedOn] = useState(null)   // the chart the days were highlighted on (charts/chartLink.js)
  const chosen = useCallback((sym, start, end, pct, chartId = null) => { setArming(false); setPickedOn(chartId); setSpan({ sym, start, end, pct }) }, [])
  const values = useMemo(() => ({ canOpenCompare: true, periodSortMode: arming, onPeriodSelected: chosen, onPeriodCancel: () => setArming(false) }), [arming, chosen])
  return { values, comparing, arming, span, ranking, pickedOn, compare, arm, sort, close: what => ({ comparing: setComparing, span: setSpan, ranking: setRanking })[what](null) }
}
