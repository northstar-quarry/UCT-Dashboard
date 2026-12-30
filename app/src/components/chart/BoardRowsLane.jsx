import { useEffect, useRef, useState } from 'react'
import { fetchTf } from './timeframes'
import { useListPointer, useRowPress } from './useRowPress'

const EARS = [['pointerdown', 'onPointerDown'], ['pointerover', 'onPointerOver'], ['pointermove', 'onPointerMove'], ['pointerleave', 'onPointerLeave']]
const OWN_USE = 'a, button, input, select, textarea, label'

/** What a press at `el` hands the chart, as its row says it (data-picks-chart), or null. Something in the row with a use of its own (the symbol's link to
 *  its page, the setup, the menu) hands it nothing; where a button covers the row, the button says it. */
function pickUnder(el, read) {
  const row = el.closest?.('[data-picks-chart]')
  if (!row) return null
  const own = el.closest(OWN_USE)
  if (own && own !== row && row.contains(own)) return null
  try { return read(JSON.parse(row.dataset.picksChart)) } catch { return null }
}

/**
 * One chart of a Journal board hears the rows of the board's lists (./boardRows.js, `rows`); it draws nothing, and is there only while its switch is on
 * (./listPressSwitch.js 'journal'). `workspace`: the chart's own stores (breadth/drill/drillWorkspace.js); `group`: its colour; `shown`: what it shows;
 * `read`: the store's own reading of what a row hands over (a symbol that is none: null).
 * A mouse only: a finger, a pen and a key press what nobody named, as before. A chart in a window of its own is on no board, and hears nothing.
 */
export default function BoardRowsLane({ rows, workspace: { groupSymsStore, groupTfStore }, group, shown, read }) {
  const [center] = useState(() => () => groupSymsStore.get()[group] || null)
  const path = useRowPress({ center, tfs: () => rows.tfs(center()), shown: shown || null })
  const [lane] = useState(() => ({ asked: center, tf: () => fetchTf(groupTfStore.get().tfs[group] || 'D'), path }))
  useEffect(() => rows.register(lane), [rows, lane])
  const heard = useListPointer(path, (el) => {
    const pick = pickUnder(el, read)
    const sym = pick && rows.offer(pick)
    return sym && rows.speaks(lane) ? sym : null
  })
  const at = useRef(null)
  useEffect(() => {
    const board = at.current?.closest('[data-jboard]')
    if (!board) return undefined
    const ears = EARS.map(([type, on]) => [type, (e) => { if (e.pointerType === 'mouse' || type === 'pointerleave') heard[on](e) }])
    for (const [type, fn] of ears) board.addEventListener(type, fn, { passive: true })
    return () => { for (const [type, fn] of ears) board.removeEventListener(type, fn) }
  }, [heard])
  return <span ref={at} hidden />
}
