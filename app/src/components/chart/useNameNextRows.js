// app/src/components/chart/useNameNextRows.js
//
// ⭐ (2026-12-01 in the theme tracker, one for every list since 2026-12-28) A LIST NAMES THE ROWS ITS NEXT ARROW LANDS ON, so the
// charts beside it prepare them (neighborFrames.publishScanNeighbors: the double buffer's hidden layer takes the first, the
// neighbour frames the rest): one and two rows on, the way the member is moving first. For a list whose arrows stop at its ends;
// the watchlist's wrap round, and it names its own (utils/scanNeighbors).
//
// WHAT IT COSTS: a hidden layer the chart already holds draws one row after each move, once the page is quiet, and reads that
// row's bars as any chart does. Nothing is named again while the rows around the selection are the same ones.
import { useEffect, useRef } from 'react'
import { publishScanNeighbors } from './neighborFrames'

const REACH = [-2, -1, 1, 2]

/**
 * `sym`: the selected row's ticker, which its charts show. `order`: the list's tickers as they stand on screen. `index`: where
 * the selection is in it. `on`: this list may name rows at all. `mayName()`: asked when it is about to: is this the list the
 * arrow keys walk? (⛔ 2026-12-03, two lists on one colour: the list that did not have the arrows named ITS next row last, and
 * every arrow of the other was refused 'shadow-other-row'.)
 */
export default function useNameNextRows({ sym, order, index, on = true, mayName = null }) {
  const at = (i) => (i >= 0 && i < order.length ? order[i] || null : null)
  const around = on && sym && index >= 0 && order.length ? REACH.map((d) => at(index + d) || '').join('\n') : null
  const was = useRef(null) // { sym, index, around, dir }: what was named last
  // (after every render, and nothing but this comparison on most: a list that was not the one the arrows walk names its rows in
  // the first render after it became that one)
  useEffect(() => {
    const w = was.current
    if (around === null || (w && w.sym === sym && w.index === index && w.around === around)) return
    if (mayName && !mayName()) return
    // the same row still selected (the rows around it changed): the way it was reached. Else up when it came from the row below.
    const dir = w && w.sym === sym ? w.dir : w && w.index === index + 1 ? -1 : 1
    was.current = { sym, index, around, dir }
    const [back2, back1, on1, on2] = around.split('\n')
    const down = [on1, on2].filter(Boolean), up = [back1, back2].filter(Boolean)
    publishScanNeighbors(sym, dir > 0 ? down : up, dir > 0 ? up : down)
  })
}
