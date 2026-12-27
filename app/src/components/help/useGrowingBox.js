// The report's text box grows with the words, from its four lines up to a cap, then scrolls inside itself
// (ReportPanel.module.css .text: field-sizing: content between a min-height and a max-height). Where a browser has
// field-sizing, the stylesheet does all of it and this hook does nothing. Where it has none, the box would stay four
// lines for ever: this sets its height from its content after each change, and the stylesheet's two bounds still hold.
//
// ⛔ NOTHING JUMPS. The height is measured and set in one layout pass, before the browser paints, and the panel's
// own scroller is put back where it was (measuring makes the box short for a moment, which can pull a scroller up).
import { useEffect, useLayoutEffect } from 'react'

/** The card's scroller (ReportPanel.jsx) and the Sheet's own (components/mobile/Sheet.jsx). */
const SCROLLERS = '[data-report-scroll], [data-sheet-body]'

function growsByItself() {
  try { return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content') } catch { return false }
}

/** Sets the box's height from its words, once, before the browser paints. */
function fit(el) {
  if (!el || growsByItself()) return
  const scroller = typeof el.closest === 'function' ? el.closest(SCROLLERS) : null
  const top = scroller ? scroller.scrollTop : 0
  el.style.height = 'auto'
  const content = el.scrollHeight
  // nothing is laid out here (a panel out of sight): the stylesheet's own height stands
  if (!content) { el.style.height = ''; return }
  el.style.height = `${content + (el.offsetHeight - el.clientHeight)}px`
  if (scroller && scroller.scrollTop !== top) scroller.scrollTop = top
}

/** `ref`: the textarea. `value`: its words. `frame`: changes when the box is mounted again in another frame. */
export default function useGrowingBox(ref, value, frame = '') {
  useLayoutEffect(() => { fit(ref.current) }, [ref, value, frame])
  // A box that got narrower or wider wraps its words differently (a phone turned on its side, a window resized):
  // the height is set again then, not at the next keystroke.
  useEffect(() => {
    if (growsByItself() || typeof window === 'undefined') return undefined
    const again = () => fit(ref.current)
    window.addEventListener('resize', again)
    return () => window.removeEventListener('resize', again)
  }, [ref])
}
