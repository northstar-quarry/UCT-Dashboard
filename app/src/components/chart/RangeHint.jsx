// app/src/components/chart/RangeHint.jsx
//
// ⭐ (2026-12-28, the speed rig: 334 of 3,743 range presses "never shown", most of them 1Y -> 5Y on 5m or 5Y on 60m) A RANGE
// BUTTON THAT CANNOT WIDEN THE VIEW SAYS SO. An axis holds about ten candles a pixel (zoomOutLimit MIN_BAR_SPACING), so on an
// intraday chart 6M, 1Y and 5Y are all framed as the most it can hold (rangeNav.rangeFrame): after one of them the next
// asks for the very frame on screen, and the press did nothing a member could see. This line above the range bar answers
// it in the press's own frame. The view is not touched. Only when the view really can go no wider (rangeAlreadyWidest):
// never on a chart whose older rows are still coming.
//
// Its text lives HERE, not in StockChart: a press renders this one line and never the chart. `api.current.show({ range,
// tf, sym })` says it, `show(null)` takes it away (the next press), and it goes by itself after RANGE_HINT_MS or in the very
// render that puts another ticker or timeframe on the chart.
// ⭐ (2026-12-28) ...AND A PRESS THAT WAITS FOR OLDER ROWS SAYS SO, in its own frame (`show({ wait: true, tf, sym })`): the view stays
// as it was until the rows it asks for are drawn, up to a few seconds, and nothing on screen said the press was heard. It
// stays until the wait ends (`endWait`: framed, replaced by a newer press, or dropped by the member's own move).
// Switch: localStorage `uct.chart.rangeHint` = '0' says nothing of a widest view (read per press); the wait's is `rangeWait`.
import { useEffect, useImperativeHandle, useState } from 'react'
import { tfLabel } from './timeframes'
import { RANGE_HINT_MS, rangeHintOn } from './rangeOptions'
import styles from '../StockChart.module.css'

export default function RangeHint({ api, tf, sym }) {
  const [said, setSaid] = useState(null)   // { range, tf, sym } | { wait: true, tf, sym } | null
  useImperativeHandle(api, () => ({
    show: (s) => setSaid(s && (s.wait || rangeHintOn()) ? { ...s } : null),
    endWait: () => setSaid((s) => (s?.wait ? null : s)),
  }), [])
  useEffect(() => {
    if (!said || said.wait) return undefined
    const t = setTimeout(() => setSaid(null), RANGE_HINT_MS)
    return () => clearTimeout(t)
  }, [said])
  // (another ticker or timeframe ended what was said: forgotten, so coming back within its time never shows it again)
  useEffect(() => { setSaid(null) }, [sym, tf])
  const on = said && said.tf === tf && said.sym === sym
  // (short on purpose: no wider than the range bar it stands on, so a phone or a small grid cell never cuts it)
  // (mounted always, empty when silent: a live region a screen reader already knows of announces its new text)
  return (
    <span role="status" data-range-hint={on && !said.wait ? said.range : undefined} data-range-wait={on && said.wait ? '' : undefined} className={styles.rangeHint}>
      {!on ? null : said.wait ? 'Loading older bars…' : `Widest ${tfLabel(tf)} view. Use a longer timeframe.`}
    </span>
  )
}
