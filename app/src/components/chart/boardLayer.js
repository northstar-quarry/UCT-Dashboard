// The keep-alive's LAYER primitive (2026-11-27): what a hidden layer carries, one definition for a kept board's slot
// (ChartsWorkspace) and a chart slot (the double-buffered row). Spread it on the layer's wrapper element.
import { useEffect, useLayoutEffect, useRef } from 'react'
import styles from './boardLayer.module.css'
import { pressKeptClipOn } from './pressSwitch'
import { noteBoardInput } from './boardVisibility'
import { registerShortcuts } from '../../pages/command/shortcutRegistry'
import { afterPaint } from '../../utils/afterPaint'

/** The wrapper props of a layer: hidden, it is the absolutely positioned, invisible, inert, aria-hidden layer;
 *  shown, it carries `shownClassName` (if any) and nothing else.
 *  `keepLayout` (the double-buffered chart slot, 2026-11-28): the hidden layer KEEPS `shownClassName` too, so a flip
 *  changes only visibility and hit-testing, never the layer's `display` (nor, since 2026-12-01, its box or containment). ⛔ Without it the chart slot's hidden layer
 *  was `display: block` and the shown one `display: flex`: every flip changed `display` on BOTH layers, and Blink
 *  rebuilds the layout tree of an element whose `display` changes, so each zoomed-out flip relaid out both panes
 *  (~50 ms of style, layout and paint in the frame that showed the press, the cloud rig's profiles of 2026-11-28).
 *  Not for a kept board: its shown slot is `display: contents`, which a hidden layer cannot keep. */
export function boardLayerProps(hidden, shownClass, { keepLayout = false } = {}) {
  // (2026-12-29, `uct.press.keptClip`) both layers of a chart slot always carry a clip, wide open on the one shown, and a flip
  // changes only its value: a clip that comes and goes makes Blink build the paint properties of both charts anew
  const shownClassName = keepLayout && shownClass && pressKeptClipOn() ? `${shownClass} ${styles.slotLayerClip}` : shownClass
  if (!hidden) return { className: shownClassName, inert: false, 'aria-hidden': undefined }
  // ⚡⚡ (2026-12-01) THE CHART SLOT'S FLIP TOGGLES ONE CLASS OF ONE NON-INHERITED PROPERTY: `.slotLayerHidden`, a clip.
  // Any INHERITED property toggled on a layer (visibility, pointer-events, the `inert` of #3259) makes Blink restyle
  // the layer's whole subtree, and a flip toggled it on BOTH layers: 1,504-2,834 elements, 40-95 ms of style at 4x CPU
  // in the frame that shows every arrow press (cloud rig run 46749700741; #3280 measured the same roots). A clip
  // restyles the two layer elements. Clipped to nothing, the layer paints nothing and is hit by nothing (a clip clips
  // hit-testing, `position: fixed` descendants too), and it keeps its box, so its canvases keep their size.
  // What `visibility: hidden` also did, and what does it now:
  //   the accessibility tree    -> aria-hidden (as before)
  //   focus                     -> useLayerFocusFixup: focus in the layer that hid moves to the front, and so does a
  //                                script's focus that lands in a clipped layer later
  //   find-in-page, select-all, -> THE REST (useLayerRest below): the hidden layer ALSO gets `visibility: hidden`, but only
  //   the Tab order                from one of those keys until the member is back on the page. A press that shows a chart
  //                                pays nothing for it.
  // The layer's box is `shownClassName`'s (doubleBuffer.module.css `.layer`), the same shown or hidden. A kept board's
  // hidden slot is `.boardSlotLayer` + `.boardSlotBox` (visibility, the box, `contain: strict`) and `inert`, as it was.
  // Railed: boardLayer.flipOnly.test.jsx.
  if (keepLayout && shownClassName) return { className: `${shownClassName} ${styles.slotLayerHidden}`, inert: false, 'aria-hidden': true }
  const className = `${styles.boardSlotLayer} ${styles.boardSlotBox}`
  // (2026-11-29, #3259) NO `inert` ON A CHART SLOT: Blink restyles the whole subtree of an element whose `inert` changes.
  // Readers that asked "am I in the hidden layer?" with `[inert]` use HIDDEN_LAYER_SELECTOR. A kept board keeps `inert`
  // (its switch is rarer, and its subtree holds more than charts).
  if (keepLayout) return { className, inert: false, 'aria-hidden': true }
  return { className, inert: true, 'aria-hidden': true }
}

/**
 * ⚡⚡ (2026-12-19, the imperative swap: useDoubleBuffer `applySwap`) A DOUBLE-BUFFERED CHART SLOT'S LAYERS SWAPPED IN THE DOM,
 * before React renders the board: `hideEl` takes exactly what `boardLayerProps(true, shown, { keepLayout: true })` renders on a
 * layer (the clip class, `aria-hidden`), `showEl` exactly what `boardLayerProps(false, shown, ...)` renders (neither), and
 * `data-db-layer` (ChartWidget) follows. React's own render of the swapped state then writes the same values (rail:
 * boardLayer.swapDom.test.jsx), so its catch-up changes nothing on screen. The rest's attribute needs the clip class to apply
 * (boardLayer.module.css), so a shown layer is visible whatever it says. Returns whether `showEl` was at rest (its whole
 * subtree is restyled in this press's frame: lib/switchSpeed SWITCH_REST counts such presses).
 */
export function swapLayerDom(hideEl, showEl) {
  const rested = showEl.hasAttribute(LAYER_REST_ATTR)
  hideEl.classList.add(styles.slotLayerHidden)
  hideEl.setAttribute('aria-hidden', 'true')
  hideEl.setAttribute('data-db-layer', 'shadow')
  showEl.classList.remove(styles.slotLayerHidden)
  showEl.removeAttribute('aria-hidden')
  showEl.setAttribute('data-db-layer', 'front')
  // (for a flip React makes, useLayerRest's commit takes the rest off)
  showEl.removeAttribute(LAYER_REST_ATTR)
  return rested
}

export const BOARD_LAYER_CLASS = styles.boardSlotLayer
/** A double-buffered chart slot's hidden-layer class (a clip, nothing inherited: see boardLayerProps). */
export const SLOT_HIDDEN_CLASS = styles.slotLayerHidden

/** Matches any hidden layer: a kept board's (inert), a bare layer's (.boardSlotLayer), a chart slot's (.slotLayerHidden). */
export const HIDDEN_LAYER_SELECTOR = `[inert], .${styles.boardSlotLayer}, .${styles.slotLayerHidden}`

/** After a flip, focus inside a layer that is now hidden moves to the front (what `inert` did by blurring it, but
 *  better: the keys go on reaching the chart shown). `layerEls()` -> the layer elements by index; `front` the shown one. */
// ⚡ (2026-12-01, the 9-chart board) the move is DECIDED in the flip's commit and MADE after it, in a microtask of the same
// task: `focus()` forces style and layout of the whole board, and inside the commit (8.5 ms of every arrow flip's key task,
// after useDoubleBuffer's own carry moved out) that layout was redone for the frame once the commit's later effects wrote
// again. After the commit every write of the switch is in: the frame reuses it. No input can come between (another task).
// ⛔ THE LAYER'S OWN DOCUMENT, never the global one: a popped-out desk is a portal into another window
// (popout/PopoutWindow.jsx), whose focus the main window's `document.activeElement` never names. Read from the main
// document, a flip in a pop-out left the focus inside the clipped pane and the chart keys went to the hidden chart.
const activeIn = (el) => { try { return el.ownerDocument.activeElement } catch { return null } }
export function useLayerFocusFixup(front, layerEls, focusFront) {
  useLayoutEffect(() => {
    const els = layerEls() || []
    for (let i = 0; i < els.length; i++) {
      const hid = els[i]
      if (i === front || !hid) continue
      const a = activeIn(hid)
      if (!a || a === hid.ownerDocument.body || !hid.contains(a)) continue
      queueMicrotask(() => {
        // focus already left the hidden layer (the double buffer's own carry, another task's move): nothing to do
        if (!hid.contains(activeIn(hid))) return
        try { focusFront?.() } catch { /* a pane mid-unmount */ }
        if (hid.contains(activeIn(hid))) { try { activeIn(hid).blur() } catch { /* detached */ } }
      })
      return
    }
  }, [front, layerEls, focusFront])
  // ...and focus that lands inside a hidden layer LATER (a Tab, a script) is sent to the front: a clipped layer's
  // controls stay focusable unless it rests, unlike a `visibility: hidden` one's. (On this page the Tab key rests it first;
  // a popped-out desk's keys are not heard.) The layer RESTS at that moment: nothing in it can take the focus again, so the
  // next Tab does not bounce off it a second time. Bound once per layer element.
  const now = useRef({ front, focusFront })
  useLayoutEffect(() => { now.current = { front, focusFront } })
  const bound = useRef([])
  useEffect(() => {
    const els = layerEls() || []
    for (let i = 0; i < els.length; i++) {
      const el = els[i]
      const was = bound.current[i]
      if (was && was.el === el) continue
      was?.off()
      bound.current[i] = null
      if (!el) continue
      const on = (e) => {
        // ⛔ (2026-12-19) hidden AS SHOWN, by its class: a layer the imperative swap showed (useDoubleBuffer `applySwap`) is
        // still React's hidden one until the catch-up, and the focus the swap carries into it must stay there
        if (now.current.front < 0 || !el.classList.contains(styles.slotLayerHidden)) return
        restLayers([el])
        try { now.current.focusFront?.() } catch { /* a pane mid-unmount */ }
        if (el.contains(activeIn(el))) { try { e.target.blur() } catch { /* detached */ } }
      }
      el.addEventListener('focusin', on)
      bound.current[i] = { el, off: () => el.removeEventListener('focusin', on) }
    }
  })
  useEffect(() => () => { for (const b of bound.current) b?.off(); bound.current = [] }, [])
}

// ── THE REST: a hidden chart layer's `visibility: hidden`, for the keys that could reach it ────────────────────────────
// A clipped layer's text can still be matched by find-in-page and taken by select-all, and its controls are still in the
// Tab order; `visibility: hidden` allows none of it. (The accessibility tree never sees the layer: `aria-hidden` is on at
// the flip.) So the hidden layers REST when one of those keys goes down (Ctrl/Cmd+F, +G, +A, F3, Tab: shortcutRegistry
// `chart.hidden*`; the page hears it before the browser acts on it): `data-layer-rest`, and
// `.slotLayerHidden[data-layer-rest]` is `visibility: hidden` (boardLayer.module.css). They WAKE when the member is back on
// the page: the window's focus (the find bar let it go) or a pointer press, one layer a frame.
// ⛔⛔ (2026-12-29) NEVER ON A TIMER, A BLUR OR A HIDDEN TAB. Waking a layer restyles its whole subtree, and a layer still at
// rest when a press shows it is woken in that press's own frame. It rested 300 ms after the last press (12-01), then 5 s
// (12-02: a list walk met it on every press), and at once on a blur. But a member READS a chart before the next press:
// traced on the signed-in Charts page with two charts, a press after 7 to 10 s restyled ~800 elements, 10-13 ms at normal
// speed and 13-53 at 3x CPU, where one within a few seconds restyles 3-45. And the click that brings the focus back from
// another window IS the press. The rest saves no memory and no work, so nothing else may take it.
// ⛔ THE PRICE: a find opened from the browser's own menu, or in a popped-out desk (its keys never reach the registry), can
// match the hidden chart's text.
// The attribute is this module's alone (React never renders it). The CSS needs BOTH the hidden class and the attribute,
// so a layer shown again is visible in the very style pass of its flip, whatever the attribute says.
export const LAYER_REST_ATTR = 'data-layer-rest'
let _back = null            // set from a rest until the member is back on the page
let _keysBound = false
/** These hidden layers rest, until the member is back on the page. */
function restLayers(els) {
  for (const el of els) el.toggleAttribute(LAYER_REST_ATTR, true)
  if (_back || !els.length) return
  _back = () => {
    window.removeEventListener('focus', _back)
    window.removeEventListener('pointerdown', _back, true)
    _back = null
    afterPaint(wakeNext)
  }
  window.addEventListener('focus', _back)
  window.addEventListener('pointerdown', _back, true)
}
/** One resting layer wakes, and the next one after the frame that took its restyle. */
function wakeNext() {
  const el = _back ? null : document.querySelector(`[${LAYER_REST_ATTR}]`)   // (_back: at rest again meanwhile)
  if (!el) return
  el.removeAttribute(LAYER_REST_ATTR)
  afterPaint(wakeNext)
}
/** Every hidden layer of this window rests, by its class: also one a board's swap hid before React has rendered it. */
function restHidden() { restLayers(document.getElementsByClassName(styles.slotLayerHidden)) }
function bindRestKeys() {
  if (_keysBound || typeof window === 'undefined') return
  _keysBound = true                                       // (heard only: the key is never prevented or stopped)
  try { registerShortcuts({ 'chart.hiddenFind': restHidden, 'chart.hiddenAll': restHidden, 'chart.hiddenTab': restHidden }) } catch { /* bound already: once per page */ }
}
/** A double-buffered slot takes part in THE REST. `layerEls()` -> the layer elements by index; `front` the shown one (-1:
 *  no slot). Every commit: the layer shown drops the mark. */
export function useLayerRest(front, layerEls) {
  const was = useRef(front)
  useLayoutEffect(() => {
    const flipped = was.current >= 0 && was.current !== front
    was.current = front
    if (front < 0) return
    bindRestKeys()
    const el = layerEls()?.[front]
    if (!el) return
    if (el.hasAttribute(LAYER_REST_ATTR)) el.removeAttribute(LAYER_REST_ATTR)
    // a pop-out's keys do not reach the page's input clock (the registry listens on the main window): there a flip IS a
    // press, and the kept boards' quiet waits must hear of it
    if (flipped && el.ownerDocument.defaultView !== window) noteBoardInput()
  })
}
