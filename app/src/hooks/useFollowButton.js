// A list or a small window that hangs on <body>, fixed to the window, belongs to a button. While it is open it stays with
// that button: when something that holds the button scrolls, or the window changes its size, `place` puts it there again;
// once the button has scrolled out of sight, `close`. (It used to stay where it was while the page went on under it.)
//
// `button` is the element or its ref; `place` and `close` are read when they are needed, so they may be new every render.
// ⛔ A change of size places it, never closes it: on a phone the keyboard leaving after a press is one.
import { useEffect, useRef } from 'react'

export default function useFollowButton(open, button, place, close) {
  const act = useRef(null)
  useEffect(() => { act.current = { place, close } })
  useEffect(() => {
    const el = open ? (button?.nodeType ? button : button?.current) : null
    if (!el) return undefined
    const doc = el.ownerDocument
    const win = doc.defaultView || window
    const placeAgain = () => act.current.place?.()
    const onScroll = (e) => {
      const box = e.target
      if (!box.contains?.(el)) return                      // the list's own rows, another part of the page
      const r = el.getBoundingClientRect()
      const seen = box.getBoundingClientRect?.()           // the document itself has none
      const [top, bottom] = seen?.height ? [Math.max(0, seen.top), Math.min(win.innerHeight, seen.bottom)] : [0, win.innerHeight]
      if (r.bottom < top || r.top > bottom) act.current.close?.()
      else placeAgain()
    }
    doc.addEventListener('scroll', onScroll, { capture: true, passive: true })
    win.addEventListener('resize', placeAgain)
    return () => { doc.removeEventListener('scroll', onScroll, { capture: true }); win.removeEventListener('resize', placeAgain) }
  }, [open, button])
}
