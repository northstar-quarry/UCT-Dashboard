import { createContext, useContext, useEffect, useLayoutEffect, useRef } from 'react'

// "Share a picture of this widget" (owner 2026-12-30): every widget has one camera button, and it captures that widget
// and nothing else. WidgetHost provides this context around its whole panel; the button sits in the widget's own footer
// beside its ⋯ when it has one (FooterShotButton), and in the frame's window controls when it has not (WidgetHeader).
//
//   toggle(buttonEl)  open / close the little window under (or over) that button
//   setSource(fn)     the widget says how its picture is made (below) → returns the release
//
// A SOURCE is optional: `async () => ({ kind, … })`, read on the press. With none, the picture is a clean copy of the
// widget's body as it stands. The kinds are widgetPicture.js's.
export const WidgetShotContext = createContext(null)

/** Hover / focus of a camera loads the picture code, so the press has nothing to wait for. */
export const warmShot = () => { import('./widgetPicture').then((m) => m.warmPicture()).catch(() => {}) }

/** A footer camera marks its widget's root ([data-shot-root]; CSS hides the header's one on it); counted, as tabs swap in one commit. */
export function markFoot(root) {
  if (!root) return undefined
  const count = (d) => {
    const n = Math.max(0, (Number(root.dataset.shotFoot) || 0) + d)
    if (n) root.dataset.shotFoot = String(n)
    else delete root.dataset.shotFoot
  }
  count(1)
  return () => count(-1)
}

const POP_W = 232
/** Where the little window goes: under a button near the top, over one near the bottom, never off the screen. */
export function popoverSpot(r, view) {
  const left = Math.max(8, Math.min(r.right - POP_W, view.innerWidth - POP_W - 8))
  return r.top > view.innerHeight / 2
    ? { left, bottom: Math.max(8, view.innerHeight - r.top + 6) }
    : { left, top: Math.max(8, r.bottom + 6) }
}

/** This widget's picture is made by `source` (its latest closure is the one called). `on` false = the plain copy. */
export function useWidgetShotSource(source, on = true) {
  const setSource = useContext(WidgetShotContext)?.setSource
  const latest = useRef(source)
  useLayoutEffect(() => { latest.current = source })
  useEffect(() => (on && setSource ? setSource(() => latest.current?.()) : undefined), [on, setSource])
}
