// The Screener's menus open beside their button, inside whatever holds it. A widget's frame clips
// what it holds, so inside one they open over the page instead: a host sets `FloatMenusContext` and
// every menu below it is drawn on the document's body, placed against its button and kept on screen.
// Without the context nothing changes.
import { createContext, useContext, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'

export const FloatMenusContext = createContext(false)
const GAP = 6
const EDGE = 8

export function placeMenu(btn, { align = 'left', width = 220, height = 320, view }) {
  const w = Math.min(width, view.width - 2 * EDGE)
  const left = align === 'right' ? btn.right - w : btn.left
  const below = view.height - btn.bottom - GAP - EDGE
  const above = btn.top - GAP - EDGE
  // Under the button, unless it would be cut there and there is more room over it.
  const up = below < Math.min(height, 240) && above > below
  return {
    position: 'fixed', right: 'auto', width: w, minWidth: 0,
    left: Math.round(Math.max(EDGE, Math.min(left, view.width - w - EDGE))),
    maxHeight: Math.round(Math.max(120, up ? above : below)),
    ...(up ? { top: 'auto', bottom: Math.round(view.height - btn.top + GAP) } : { top: Math.round(btn.bottom + GAP) }),
  }
}

// `draw(element)` puts an open menu where it belongs; `style` goes on it.
export default function useFloatMenu(open, btnRef, { align, width, height } = {}) {
  const on = useContext(FloatMenusContext)
  const [spot, setSpot] = useState(null) // { style, body }
  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- measured from the button after it is drawn; a closed menu keeps no place
    if (!on || !open || !btnRef.current) { setSpot(null); return undefined }
    const doc = btnRef.current.ownerDocument // a popped-out widget lives in a window of its own
    const win = doc.defaultView
    const place = () => {
      if (!btnRef.current) return
      setSpot({ body: doc.body, style: placeMenu(btnRef.current.getBoundingClientRect(), { align, width, height, view: { width: win.innerWidth, height: win.innerHeight } }) })
    }
    place()
    win.addEventListener('resize', place)
    win.addEventListener('scroll', place, true)
    return () => { win.removeEventListener('resize', place); win.removeEventListener('scroll', place, true) }
  }, [on, open, btnRef, align, width, height])
  return { floats: on, style: on ? spot?.style : null, draw: el => (!on ? el : spot ? createPortal(el, spot.body) : null) }
}
