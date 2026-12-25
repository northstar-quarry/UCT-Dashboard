// Layout must not move the thing the member has just pressed (Release 2 fix round, item 2).
//
// The card and the phone sheet are anchored to the BOTTOM of the screen, so what opens in them opens upward and the
// pressed control keeps its place by itself (ReportPanel.module.css, the fold's reversed order). That holds until the
// panel is as tall as it may be: from there its content scrolls, and new lines above a control push it down the
// scroller. This hook takes the control's place on the press and, once the layout has changed, scrolls the panel's
// own scroller by exactly as much as the control moved. It follows the fold's 160 ms opening frame by frame.
// It only ever scrolls the panel's scroller: where there is none (a panel shorter than its limit), it does nothing.
import { useEffect, useLayoutEffect, useRef } from 'react'

/** How long a place is held after the press: the fold's 160 ms opening and a few frames. */
export const HOLD_MS = 260

/** The card's scroller (ReportPanel.jsx) and the Sheet's own (components/mobile/Sheet.jsx). */
const SCROLLERS = '[data-report-scroll], [data-sheet-body]'

/** Takes `el`'s place on screen now; the function returned scrolls the panel's scroller so it is there again.
 *  Null when the element is in no scroller. */
export function placeOf(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function' || typeof el.closest !== 'function') return null
  const scroller = el.closest(SCROLLERS)
  if (!scroller) return null
  const top = el.getBoundingClientRect().top
  return () => {
    const moved = el.getBoundingClientRect().top - top
    if (Math.abs(moved) >= 0.5) scroller.scrollTop += moved
  }
}

/** `hold(el)` in a press handler, before the state change that re-lays the panel out. */
export default function useHeldPlace() {
  const pending = useRef(null)
  const frame = useRef(0)
  useLayoutEffect(() => {
    const restore = pending.current
    if (!restore) return
    pending.current = null
    restore()
    if (typeof requestAnimationFrame !== 'function') return
    if (frame.current) cancelAnimationFrame(frame.current)
    const until = Date.now() + HOLD_MS
    const tick = () => {
      restore()
      frame.current = Date.now() < until ? requestAnimationFrame(tick) : 0
    }
    frame.current = requestAnimationFrame(tick)
  })
  useEffect(() => () => {
    if (frame.current && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame.current)
  }, [])
  return (el) => { pending.current = placeOf(el) }
}
