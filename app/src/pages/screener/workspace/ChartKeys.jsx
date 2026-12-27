// Up, down and Space on a chart step the list it follows, as on Charts (boardKeys.js stepFrom). Drawn once on a board.
// A key pressed in a widget's own window reaches this page as a copy that carries the press itself (`pressed`, charts/popout/
// PopoutWindow.jsx), and `OwnChart`, drawn in that window, says which chart has it: a window without one is another page's.
import { useEffect } from 'react'
import isModalOpen from '../../../utils/modalOpen'
import { useWorkspace } from '../../charts/WorkspaceContext'
import { registerShortcuts } from '../../command/shortcutRegistry'
import { stepFrom } from './boardKeys'
import { useScreenerBoard } from './screenBus'

/** In the window of a chart that has one: that chart's colour. */
export const OwnChart = ({ color }) => <i hidden data-own-chart={color || ''} />

// A drawing that is selected takes the arrows, which move it (chart/ChartDrawingOverlay.jsx): one on the chart in use, or on
// any with none in use. (Not in a chart's own window, where a drawing never hears them.)
const forDrawing = e => e.key !== ' ' && !!(e.target.closest?.('[data-chart-color]') || document).querySelector('[data-drawing-held]')

export default function ChartKeys() {
  const { bus } = useScreenerBoard(), { activeWatchlistRef } = useWorkspace()
  useEffect(() => registerShortcuts({ 'screener.chartStep': e => {
    const press = e.pressed || e, own = e.pressed && (press.target.ownerDocument || press.target).querySelector('[data-own-chart]')
    if (e.defaultPrevented || (e.pressed ? !own : forDrawing(e))) return
    const to = stepFrom(press, bus, activeWatchlistRef?.current ?? null, own?.dataset.ownChart || null)
    if (!to || isModalOpen(press.target)) return
    e.preventDefault()
    e.stopImmediatePropagation() // one press, one answer: Space also plays a video that is open
    if (activeWatchlistRef) activeWatchlistRef.current = to.id // Charts' own lists beside it leave the keys alone from now on
    to.list.acts.step(to.by)
  } }), [bus, activeWatchlistRef])
  return null
}
