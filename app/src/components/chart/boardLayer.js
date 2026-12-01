// The keep-alive's LAYER primitive (2026-11-27): what a hidden layer carries, one definition for a kept board's slot
// (ChartsWorkspace) and a chart slot (the double-buffered row). Spread it on the layer's wrapper element.
import { useLayoutEffect } from 'react'
import styles from './boardLayer.module.css'

/** The wrapper props of a layer: hidden, it is the absolutely positioned, invisible, inert, aria-hidden layer;
 *  shown, it carries `shownClassName` (if any) and nothing else.
 *  `keepLayout` (the double-buffered chart slot, 2026-11-28): the hidden layer KEEPS `shownClassName` too, so a flip
 *  changes only visibility and hit-testing, never the layer's `display`. ⛔ Without it the chart slot's hidden layer
 *  was `display: block` and the shown one `display: flex`: every flip changed `display` on BOTH layers, and Blink
 *  rebuilds the layout tree of an element whose `display` changes, so each zoomed-out flip relaid out both panes
 *  (~50 ms of style, layout and paint in the frame that showed the press, the cloud rig's profiles of 2026-11-28).
 *  Not for a kept board: its shown slot is `display: contents`, which a hidden layer cannot keep. */
// EXPERIMENT (step 5, the lead): a double-buffer layer flips by an INLINE style write, never a class change: no selector
// matching is scheduled on the layer's subtree for a class, and the class list never changes
const DB_HIDDEN_STYLE = Object.freeze({ visibility: 'hidden', pointerEvents: 'none' })
const DB_SHOWN_STYLE = Object.freeze({})
export function boardLayerProps(hidden, shownClassName, { keepLayout = false } = {}) {
  if (keepLayout) return { className: shownClassName, style: hidden ? DB_HIDDEN_STYLE : DB_SHOWN_STYLE, inert: false, 'aria-hidden': hidden ? true : undefined }
  if (!hidden) return { className: shownClassName, inert: false, 'aria-hidden': undefined }
  const className = keepLayout && shownClassName ? `${shownClassName} ${styles.boardSlotLayer}` : styles.boardSlotLayer
  // ⛔ (2026-11-29, the cloud rig's invalidation trace) NO `inert` ON THE DOUBLE-BUFFERED CHART SLOT. Blink restyles the
  // WHOLE SUBTREE of an element whose `inert` changes ("Attribute inert"), and a flip toggles it on both layers: 1,428
  // elements, ~10 ms of style in the frame that shows every arrow press. `visibility: hidden` (.boardSlotLayer, a cheap
  // independent inherited property) already keeps the hidden layer out of hit-testing, focus, find-in-page and the
  // accessibility tree, and nothing inside a chart sets `visibility: visible` (railed: boardLayer.noInert.test.js).
  // What inert also did, BLUR a focused element whose layer hides, is useLayerFocusFixup below. Readers that asked
  // "am I in the hidden layer?" with `[inert]` use HIDDEN_LAYER_SELECTOR. A kept board keeps `inert` (its switch is
  // rarer, and its subtree holds more than charts).
  if (keepLayout) return { className, inert: false, 'aria-hidden': true }
  return { className, inert: true, 'aria-hidden': true }
}

export const BOARD_LAYER_CLASS = styles.boardSlotLayer

/** Matches any hidden layer: a kept board's (inert) and a double-buffered chart slot's (only the class). */
export const HIDDEN_LAYER_SELECTOR = `[inert], .${styles.boardSlotLayer}, [data-db-layer][aria-hidden="true"]`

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
}
