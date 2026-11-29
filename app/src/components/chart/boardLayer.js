// The keep-alive's LAYER primitive (2026-11-27): what a hidden layer carries, one definition for a kept board's slot
// (ChartsWorkspace) and a chart slot (the double-buffered row). Spread it on the layer's wrapper element.
import { useEffect, useLayoutEffect, useRef } from 'react'
import styles from './boardLayer.module.css'

/** The wrapper props of a layer: hidden, it is the absolutely positioned, invisible, inert, aria-hidden layer;
 *  shown, it carries `shownClassName` (if any) and nothing else.
 *  `keepLayout` (the double-buffered chart slot, 2026-11-28): the hidden layer KEEPS `shownClassName` too, so a flip
 *  changes only visibility and hit-testing, never the layer's `display`. ⛔ Without it the chart slot's hidden layer
 *  was `display: block` and the shown one `display: flex`: every flip changed `display` on BOTH layers, and Blink
 *  rebuilds the layout tree of an element whose `display` changes, so each zoomed-out flip relaid out both panes
 *  (~50 ms of style, layout and paint in the frame that showed the press, the cloud rig's profiles of 2026-11-28).
 *  Not for a kept board: its shown slot is `display: contents`, which a hidden layer cannot keep. */
export function boardLayerProps(hidden, shownClassName, { keepLayout = false } = {}) {
  if (!hidden) return { className: shownClassName, inert: false, 'aria-hidden': undefined }
  // ⛔⛔ (2026-11-29, measured) THE CHART SLOT HIDES WITH NON-INHERITED PROPERTIES ONLY. A flip that toggles an INHERITED
  // property on a layer (visibility, pointer-events, inert) restyles the layer's whole subtree as soon as anything in
  // it uses a CSS custom property, or holds an svg, a canvas or a font-inheriting button: Blink's independent-
  // inheritance fast path is off for such a subtree. Every chart is all four, so the hide/show cost 1,428 elements and
  // ~10 ms of style in the frame of every arrow press (cloud rig trace+inv, run 46286468224: only "Related style rule"
  // on the two layers, after #3259 took inert away). Local Chrome counts for one toggle over 2 x 350 such children:
  // visibility or pointer-events alone 702-1,402; opacity, z-index or clip-path 2 (layertoggle.mjs).
  // `.slotLayerHidden` is `clip-path: inset(50%)`: nothing painted, nothing hit (a clip clips hit-testing), and the
  // layer keeps its box, so its canvases keep their size. aria-hidden keeps it out of the accessibility tree;
  // useLayerFocusFixup keeps focus out of it (a clipped control can still take a Tab).
  if (keepLayout && shownClassName) return { className: `${shownClassName} ${styles.slotLayerHidden}`, inert: false, 'aria-hidden': true }
  const className = styles.boardSlotLayer
  // (2026-11-29) NO `inert` ON THE CHART SLOT either (#3259): it is inherited too. What inert also did, blur a focused
  // element whose layer hides and keep a Tab out, is useLayerFocusFixup below; readers that asked "am I in the hidden
  // layer?" use HIDDEN_LAYER_SELECTOR. A kept board keeps `inert` (its switch is rarer, its subtree holds more than charts).
  if (keepLayout) return { className, inert: false, 'aria-hidden': true }
  return { className, inert: true, 'aria-hidden': true }
}

export const BOARD_LAYER_CLASS = styles.boardSlotLayer
/** The chart slot's hidden-layer class (clip only: see boardLayerProps). */
export const SLOT_HIDDEN_CLASS = styles.slotLayerHidden

/** Matches any hidden layer: a kept board's (inert), a bare layer's (.boardSlotLayer), a chart slot's (.slotLayerHidden). */
export const HIDDEN_LAYER_SELECTOR = `[inert], .${styles.boardSlotLayer}, .${styles.slotLayerHidden}`

/** After a flip, focus inside a layer that is now hidden moves to the front (what `inert` did by blurring it, but
 *  better: the keys go on reaching the chart shown). `layerEls()` -> the layer elements by index; `front` the shown one. */
export function useLayerFocusFixup(front, layerEls, focusFront) {
  useLayoutEffect(() => {
    const a = typeof document !== 'undefined' ? document.activeElement : null
    if (!a || a === document.body) return
    const els = layerEls() || []
    for (let i = 0; i < els.length; i++) {
      if (i !== front && els[i] && els[i].contains(a)) {
        try { focusFront?.() } catch { /* a pane mid-unmount */ }
        if (els[i].contains(document.activeElement)) { try { a.blur() } catch { /* detached */ } }
        return
      }
    }
  }, [front, layerEls, focusFront])
  // ...and a Tab (or a script's focus) that lands inside a hidden layer later is sent to the front: a clipped layer's
  // controls stay focusable, unlike a `visibility: hidden` one's
  const frontRef = useRef(front)
  frontRef.current = front
  const focusFrontRef = useRef(focusFront)
  focusFrontRef.current = focusFront
  useEffect(() => {
    const els = (layerEls() || []).filter(Boolean)
    const offs = els.map((el, i) => {
      const on = (e) => {
        if (i === frontRef.current) return
        try { focusFrontRef.current?.() } catch { /* a pane mid-unmount */ }
        if (el.contains(document.activeElement)) { try { e.target.blur() } catch { /* detached */ } }
      }
      el.addEventListener('focusin', on)
      return () => el.removeEventListener('focusin', on)
    })
    return () => { for (const off of offs) off() }
  })
}
