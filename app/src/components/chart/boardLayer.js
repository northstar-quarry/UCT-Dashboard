// The keep-alive's LAYER primitive (2026-11-27): what a hidden layer carries, one definition for a kept board's slot
// (ChartsWorkspace) and a chart slot (the double-buffered row). Spread it on the layer's wrapper element.
import { useLayoutEffect } from 'react'
import styles from './boardLayer.module.css'

/** The wrapper props of a layer: hidden, it is the absolutely positioned, invisible, inert, aria-hidden layer;
 *  shown, it carries `shownClassName` (if any) and nothing else.
 *  `keepLayout` (the double-buffered chart slot, 2026-11-28): the hidden layer KEEPS `shownClassName` too, so a flip
 *  changes only visibility and hit-testing, never the layer's `display` (nor, since 2026-12-01, its box or containment). ⛔ Without it the chart slot's hidden layer
 *  was `display: block` and the shown one `display: flex`: every flip changed `display` on BOTH layers, and Blink
 *  rebuilds the layout tree of an element whose `display` changes, so each zoomed-out flip relaid out both panes
 *  (~50 ms of style, layout and paint in the frame that showed the press, the cloud rig's profiles of 2026-11-28).
 *  Not for a kept board: its shown slot is `display: contents`, which a hidden layer cannot keep. */
export function boardLayerProps(hidden, shownClassName, { keepLayout = false } = {}) {
  if (!hidden) return { className: shownClassName, inert: false, 'aria-hidden': undefined }
  // ⚡ (2026-12-01) THE CHART SLOT'S FLIP TOGGLES ONE CLASS OF TWO INHERITED PROPERTIES (`visibility`, `pointer-events`).
  // The layer's box is `shownClassName`'s (doubleBuffer.module.css `.layer`: absolute, inset 0), the same shown or
  // hidden. A kept board's hidden slot also takes `.boardSlotBox` (the box and `contain: strict`): its shown slot is
  // `display: contents` and has no box to share. Railed: boardLayer.flipOnly.test.jsx.
  const className = keepLayout && shownClassName
    ? `${shownClassName} ${styles.boardSlotLayer}`
    : `${styles.boardSlotLayer} ${styles.boardSlotBox}`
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
export const HIDDEN_LAYER_SELECTOR = `[inert], .${styles.boardSlotLayer}`

/** After a flip, focus inside a layer that is now hidden moves to the front (what `inert` did by blurring it, but
 *  better: the keys go on reaching the chart shown). `layerEls()` -> the layer elements by index; `front` the shown one. */
// ⚡ (2026-12-01, the 9-chart board) the move is DECIDED in the flip's commit and MADE after it, in a microtask of the same
// task: `focus()` forces style and layout of the whole board, and inside the commit (8.5 ms of every arrow flip's key task,
// after useDoubleBuffer's own carry moved out) that layout was redone for the frame once the commit's later effects wrote
// again. After the commit every write of the switch is in: the frame reuses it. No input can come between (another task).
export function useLayerFocusFixup(front, layerEls, focusFront) {
  useLayoutEffect(() => {
    const a = typeof document !== 'undefined' ? document.activeElement : null
    if (!a || a === document.body) return
    const els = layerEls() || []
    for (let i = 0; i < els.length; i++) {
      if (i !== front && els[i] && els[i].contains(a)) {
        const hid = els[i]
        queueMicrotask(() => {
          // focus already left the hidden layer (the double buffer's own carry, another task's move): nothing to do
          if (!hid.contains(document.activeElement)) return
          try { focusFront?.() } catch { /* a pane mid-unmount */ }
          if (hid.contains(document.activeElement)) { try { document.activeElement.blur() } catch { /* detached */ } }
        })
        return
      }
    }
  }, [front, layerEls, focusFront])
}
