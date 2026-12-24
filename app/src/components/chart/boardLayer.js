// The keep-alive's LAYER primitive (2026-11-27): what a hidden layer carries, one definition for a kept board's slot
// (ChartsWorkspace) and a chart slot (the double-buffered row). Spread it on the layer's wrapper element.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import styles from './boardLayer.module.css'
import { msSinceBoardInput, noteBoardInput } from './boardVisibility'
import { slowPressDevice } from './pressBoard'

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
  // ⚡⚡ (2026-12-01) THE CHART SLOT'S FLIP TOGGLES ONE CLASS OF ONE NON-INHERITED PROPERTY: `.slotLayerHidden`, a clip.
  // Any INHERITED property toggled on a layer (visibility, pointer-events, the `inert` of #3259) makes Blink restyle
  // the layer's whole subtree, and a flip toggled it on BOTH layers: 1,504-2,834 elements, 40-95 ms of style at 4x CPU
  // in the frame that shows every arrow press (cloud rig run 46749700741; #3280 measured the same roots). A clip
  // restyles the two layer elements. Clipped to nothing, the layer paints nothing and is hit by nothing (a clip clips
  // hit-testing, `position: fixed` descendants too), and it keeps its box, so its canvases keep their size.
  // What `visibility: hidden` also did, and what does it now:
  //   the accessibility tree    -> aria-hidden (as before)
  //   focus                     -> useLayerFocusFixup: focus in the layer that hid moves to the front, and so does a
  //                                Tab or a script's focus that lands in a clipped layer later
  //   find-in-page (Ctrl+F)     -> THE REST (useLayerRest below): once the member has made no press for LAYER_REST_MS,
  //                                or the window loses focus (the find bar takes it), the hidden layer ALSO gets
  //                                `visibility: hidden`, in idle time. Held and rapid flips never pay for it; the
  //                                first press after a rest un-hides ONE layer's subtree (the new front's).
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
 * (boardLayer.module.css), so a shown layer is visible whatever it says.
 */
export function swapLayerDom(hideEl, showEl) {
  hideEl.classList.add(styles.slotLayerHidden)
  hideEl.setAttribute('aria-hidden', 'true')
  hideEl.setAttribute('data-db-layer', 'shadow')
  showEl.classList.remove(styles.slotLayerHidden)
  showEl.removeAttribute('aria-hidden')
  showEl.setAttribute('data-db-layer', 'front')
  // (useLayerRest's commit takes the rest off the layer shown; the catch-up's commit rests the hidden one as after any flip)
  showEl.removeAttribute(LAYER_REST_ATTR)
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
  // controls stay focusable until the layer rests, unlike a `visibility: hidden` one's. The layer RESTS at that moment
  // (nothing in it can take the focus again: the next Tab does not bounce off it a second time). Bound once per layer
  // element.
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
        restNow(el)
        try { now.current.focusFront?.() } catch { /* a pane mid-unmount */ }
        if (el.contains(activeIn(el))) { try { e.target.blur() } catch { /* detached */ } }
      }
      el.addEventListener('focusin', on)
      bound.current[i] = { el, off: () => el.removeEventListener('focusin', on) }
    }
  })
  useEffect(() => () => { for (const b of bound.current) b?.off(); bound.current = [] }, [])
}

// ── THE REST: a hidden chart layer's `visibility: hidden`, taken in idle time ──────────────────────────────────────────
// A clipped layer's text can still be matched by find-in-page, which `visibility: hidden` never allowed. So a hidden
// layer RESTS once the member has stopped: `data-layer-rest` on it, and `.slotLayerHidden[data-layer-rest]` is
// `visibility: hidden` (boardLayer.module.css). That restyles the layer's subtree, which is why it never happens in a
// flip: only LAYER_REST_MS after the page's last key, pointer or wheel press (boardVisibility's input clock: any press
// puts it off), ONE layer per frame, so a press that arrives meanwhile waits behind one layer's restyle at most; and at
// once when the window loses focus or the tab hides (the find bar takes the focus; nobody is watching a frame).
// The attribute is this module's alone (React never renders it). The CSS needs BOTH the hidden class and the attribute,
// so a layer shown again is visible in the very style pass of its flip, whatever the attribute says.
// (2026-12-02, cloud rig run 46831408511, same base, 4x CPU) WHY 5 s AND NOT 300 ms. With the rest at 300 ms a member
// walking a list (a press every second or two) found the incoming layer at rest on nearly every press, and un-resting
// it restyled its whole subtree in the press's frame: 406-789 elements a press on the owner's board, 5-758 on one
// chart. With no rest between presses the flip restyles 8-10. So the rest waits until the member has really stopped.
// ⛔ THE PRICE, accepted by the lead: for 5 s after the last press (it was ~0.3 s) a clipped layer's text can still be
// matched by find-next or taken by select-all. (The accessibility tree never sees it: `aria-hidden` is on at the flip.)
// Opening the find bar blurs the window, and blur, a hidden tab and focus landing in the layer still rest it AT ONCE.
/** How long after the page's last press a hidden chart layer takes `visibility: hidden`. */
export const LAYER_REST_MS = 5000
export const LAYER_REST_ATTR = 'data-layer-rest'
const _pending = new Set()
// (R3, review of #6232 F3) a PAINTED slot's hidden layers: rested only at once (blur, a hidden tab, focus in it), never on
// the timer, so the layer stays painted (opacity 0) through a pause and the press after it is still a compositor flip
const _atOnceOnly = new Set()
let _armed = false
const _restClocks = typeof WeakSet === 'function' ? new WeakSet() : null   // the windows whose blur / hide are watched
/** Is the layer in a painted slot (its parent carries the painted class, boardLayer.module.css .paintedSlot)? */
const inPaintedSlot = (el) => { try { return !!el.parentElement?.classList.contains(styles.paintedSlot) } catch { return false } }
const winOf = (el) => { try { return el.ownerDocument.defaultView || null } catch { return null } }
const _restStats = { rested: 0, atOnce: 0 }
/** (rails, the rig) how many hidden layers took the rest on this page, how many of them at once (blur, a quiet mount) */
export function layerRestStats() { return { ..._restStats, pending: _pending.size, atOnceOnly: _atOnceOnly.size } }
export function __resetLayerRestForTests() { _pending.clear(); _atOnceOnly.clear(); _armed = false; _restStats.rested = 0; _restStats.atOnce = 0 }
function rest(el, atOnce) {
  if (!el.isConnected || !el.classList.contains(styles.slotLayerHidden) || el.hasAttribute(LAYER_REST_ATTR)) return false
  el.setAttribute(LAYER_REST_ATTR, '')
  _restStats.rested++
  if (atOnce) _restStats.atOnce++
  return true
}
/** The longest the pump waits for a frame that may never come (the tab hid after the frame was asked for). */
export const LAYER_REST_FRAME_TIMEOUT_MS = 250
function afterFrame(fn) {
  // the next step runs in a task AFTER a frame took this one's restyle (no frames in a hidden tab: a plain timer)
  if (typeof requestAnimationFrame !== 'function' || (typeof document !== 'undefined' && document.hidden)) { setTimeout(fn, 16); return }
  // ⛔ a frame asked for just before the tab hides never comes: without the timer the pump stayed armed for good and
  // no layer queued afterwards ever rested
  let ran = false
  const once = () => { if (ran) return; ran = true; fn() }
  requestAnimationFrame(() => setTimeout(once, 0))
  setTimeout(once, LAYER_REST_FRAME_TIMEOUT_MS)
}
/** How long a rest that is due waits for the main thread to be idle before it runs anyway. */
export const LAYER_REST_IDLE_TIMEOUT_MS = 2000
function whenIdle(fn) {
  // quiet INPUT is not a quiet main thread: 300 ms after a press a slow machine is still drawing the row ahead
  // (measured at 4x CPU, run 46794716695: key -> commit alone is 260-390 ms). The rest waits for an idle period.
  if (typeof requestIdleCallback === 'function') requestIdleCallback(fn, { timeout: LAYER_REST_IDLE_TIMEOUT_MS })
  else fn()
}
function pump() {
  _armed = false
  if (!_pending.size) return
  const left = LAYER_REST_MS - msSinceBoardInput()
  if (left > 0) { _armed = true; setTimeout(pump, left); return }
  _armed = true
  whenIdle(() => {
    _armed = false
    if (LAYER_REST_MS - msSinceBoardInput() > 0) { pump(); return }   // a press came while it waited for idle
    for (const el of _pending) {
      _pending.delete(el)
      if (rest(el, false)) break   // one layer's subtree per frame
    }
    if (_pending.size) { _armed = true; afterFrame(pump) }
  })
}
/** Every hidden layer waiting takes the rest now (`win`: only that window's; it lost focus, or its tab hid). */
export function restLayersNow(win = null) {
  for (const el of [..._pending, ..._atOnceOnly]) {
    if (win && winOf(el) !== win) continue
    _pending.delete(el)
    _atOnceOnly.delete(el)
    rest(el, true)
  }
}
/** This one layer takes the rest now (focus landed inside it). */
function restNow(el) {
  _pending.delete(el)
  _atOnceOnly.delete(el)
  rest(el, true)
}
// ⛔ PER WINDOW: a popped-out desk's layers live in another window, with its own blur, its own find bar and its own
// tab visibility. Bound once per window the first time one of its layers is queued (the window's own listeners die
// with it).
function ensureRestClock(el) {
  const win = winOf(el)
  if (!win || !_restClocks || _restClocks.has(win) || typeof win.addEventListener !== 'function') return
  _restClocks.add(win)
  win.addEventListener('blur', () => restLayersNow(win))
  win.document.addEventListener('visibilitychange', () => { if (win.document.hidden) restLayersNow(win) })
}
function queueRest(el) {
  ensureRestClock(el)
  _pending.add(el)
  if (_armed) return
  _armed = true
  setTimeout(pump, LAYER_REST_MS)   // (only how soon pump looks: pump itself asks the input clock, and waits out the rest)
}
/** The rest of a double-buffered slot's hidden layers. `layerEls()` -> the layer elements by index; `front` the shown
 *  one (-1: no slot). Every commit: the layer shown drops the mark, every other layer is queued for it (a layer that
 *  MOUNTS hidden in a quiet spell takes it at once: it has no style yet to redo). */
export function useLayerRest(front, layerEls) {
  const seen = useRef(null)
  if (seen.current == null) seen.current = new WeakSet()
  const queued = useRef(null)   // the elements this slot queued (at unmount the ref callbacks have already cleared layerEls())
  if (queued.current == null) queued.current = new Set()
  useLayoutEffect(() => {
    if (front < 0) return
    const els = layerEls() || []
    for (let i = 0; i < els.length; i++) {
      const el = els[i]
      if (!el) continue
      const fresh = !seen.current.has(el)
      seen.current.add(el)
      if (i === front) {
        // (a rest still queued for it is refused by rest(): the layer shown has no hidden class)
        if (el.hasAttribute(LAYER_REST_ATTR)) el.removeAttribute(LAYER_REST_ATTR)
        _atOnceOnly.delete(el)
      } else if (!el.hasAttribute(LAYER_REST_ATTR) && inPaintedSlot(el)) {
        // a painted slot's hidden layer: no timer (it would unpaint it), only the at-once rests
        _pending.delete(el)
        ensureRestClock(el)
        _atOnceOnly.add(el)
        queued.current.add(el)
      } else if (!el.hasAttribute(LAYER_REST_ATTR) && !_pending.has(el)) {
        if (fresh && msSinceBoardInput() >= LAYER_REST_MS) rest(el, true)
        else {
          // a pop-out's keys do not reach the page's input clock (the registry listens on the main window): there a
          // layer hidden after its first commit IS a press (a flip), so the rest waits its quiet spell out from it
          if (!fresh && typeof window !== 'undefined' && winOf(el) && winOf(el) !== window) noteBoardInput()
          queued.current.add(el)
          queueRest(el)
        }
      }
    }
  })
  useEffect(() => () => { for (const el of queued.current) { _pending.delete(el); _atOnceOnly.delete(el) } queued.current.clear() }, [])
}

// ── THE PAINTED SLOT (2026-12-23, R3): a double-buffered slot whose hidden layer stays painted ────────────────────────────
// boardLayer.module.css `.paintedSlot` (on the SLOT element, never on a layer): the hidden layer is opacity 0 on its own
// composited layer under the front, not clipped to nothing, so a flip is a compositor change (no first paint in its frame).
// THE PRICE IS GPU MEMORY: each painted slot rasters its hidden layer's DOM (header, legend, labels; the chart canvases
// have their backing stores either way) into tiles, at most its box x DPR^2 x 4 bytes (a 1200x700 pane at DPR 2: ~13 MB,
// less in practice: blank tiles are solid-colour and keep no texture). So the page holds at most PAINTED_SLOTS_MAX painted
// slots, first come first served by mount order (a board of 8 charts paints 4 and clips the other 4 as before), none on a
// device reporting less than PAINTED_SLOT_MIN_DEVICE_GB, none on a page that has MEASURED itself slow (below), none with
// localStorage `uct.paintedSlot` = '0' (the A/B switch and the kill). A granted slot keeps its token until it unmounts or
// the page measures slow (never upgraded in place: a slot that gains its compositing later repaints once, outside a flip).
// ⛔⛔ (2026-12-24, cloud A/B c-r3g, run 51595302395, slow device: 4 GB, 4 cores, software GL) A SLOW DEVICE KEEPS THE
// CLIPPED (single-painted) PATH. Painted there, every trigger was worse: p50 typed 145 vs 107, click 66 vs 62, arrow 91 vs
// 68 ms, the <=60 share 10-13 points down. Read off the rig's own rows (8 pairs, flips only): a flip whose window held NO
// long frame was as fast painted as clipped (arrow 39 vs 42, click 50 vs 48, typed 52 vs 51 ms p50), so the paint the
// painted slot takes out of the flip frame is worth ~0 on that device; but MORE flips had a long frame in their window
// (arrow 64% vs 51%, typed 73% vs 65%) and the long frames were longer (arrow 119 vs 99 ms a flip: rendering 39 vs 31,
// forced style+layout 9.2 vs 2.6, the key handler 41 vs 32; typed 231 vs 186: rendering 92 vs 66). That is the hidden
// layer painted and rastered on every re-target while it is unclipped (review of #6232 R2-2), on a main thread already
// saturated through a switch and a raster that is CPU (software GL). Moving the paint does not pay where there is no
// headroom to move it into. So the painted slot is for devices that report 8 GB or more (deviceMemory is bucketed and
// capped at 8: '8' = 8 or more; unreported, as on Safari and Firefox, is allowed and left to the measurement), and it
// stops for the page's session once the page measures slow (pressBoard.slowPressDevice: its hidden pre-renders' median
// over PRESS_RENDER_SLOW_MS), whatever the device reports.
export const PAINTED_SLOTS_MAX = 4
export const PAINTED_SLOT_MIN_DEVICE_GB = 8
export const PAINTED_SLOT_KEY = 'uct.paintedSlot'
export const PAINTED_SLOT_CLASS = styles.paintedSlot
const _painted = new Set()
const _waiting = new Set()   // (review of #6232 F6) retry callbacks of slots refused for want of a token
function _publish() {
  // (review of #6232 F7) the A/B's readout: window.__uctPaintedSlots
  try {
    const nav = globalThis.navigator
    globalThis.__uctPaintedSlots = {
      count: _painted.size, max: PAINTED_SLOTS_MAX, waiting: _waiting.size,
      deviceMemory: typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : null, allowed: paintedSlotAllowed(),
      measuredSlow: _measuredSlow,
    }
  } catch { /* a readout only */ }
}
function _release(owner) {
  if (!_painted.delete(owner)) return
  _publish()
  // the freed token goes to a slot that is waiting (the first that takes it; the others go on waiting)
  for (const retry of [..._waiting]) { try { retry() } catch { /* its own */ } if (_painted.size >= PAINTED_SLOTS_MAX) break }
}
// latched: a page that measured slow once stays on the clip (a median that dips back under the bar would otherwise
// promote and demote both layers of every slot, a repaint each way)
let _measuredSlow = false
/** Has this page measured itself a slow device (`probe`: pressBoard.slowPressDevice; injectable for the rails)? Latched. */
export function paintedSlotMeasuredSlow(probe = slowPressDevice) {
  if (!_measuredSlow) { try { if (probe()) _measuredSlow = true } catch { /* not measured */ } }
  return _measuredSlow
}
/** May this page paint another slot? (`nav`, `storage`, `probe`: injectable for the rails.) */
export function paintedSlotAllowed(nav = globalThis.navigator, storage = globalThis.localStorage, probe = slowPressDevice) {
  try { if (storage && storage.getItem(PAINTED_SLOT_KEY) === '0') return false } catch { /* storage refused: the default */ }
  const gb = typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : null
  if (gb != null && gb < PAINTED_SLOT_MIN_DEVICE_GB) return false
  return !paintedSlotMeasuredSlow(probe)
}
/** Take a painted token for `owner`; returns its release, or null (none left / not allowed). */
export function acquirePaintedSlot(owner, opts = {}) {
  if (_painted.has(owner)) return () => _release(owner)
  if (!paintedSlotAllowed(opts.nav, opts.storage, opts.probe) || _painted.size >= PAINTED_SLOTS_MAX) return null
  _painted.add(owner)
  _publish()
  return () => _release(owner)
}
export function paintedSlotCount() { return _painted.size }
export function paintedSlotWaiting() { return _waiting.size }
export function __resetPaintedSlotsForTests() { _painted.clear(); _waiting.clear(); _measuredSlow = false; _publish() }
/** The slot element's extra class: PAINTED_SLOT_CLASS while `on` (the double buffer is on) and a token is held, else ''.
 *  A slot refused for want of a token waits, and takes the next one released (review of #6232 F6). A page that measures
 *  slow drops the class at its next render and gives the token back (the slot is clipped again: one repaint, once). */
export function usePaintedSlot(on) {
  const [granted, setGranted] = useState(false)
  const owner = useRef(null)
  if (owner.current == null) owner.current = {}
  // read in render: the latch only ever turns true, and a chart re-renders on every switch
  const live = !!on && !paintedSlotMeasuredSlow()
  useEffect(() => {
    if (!live) return undefined
    let release = null
    const tryTake = () => {
      if (release) return
      release = acquirePaintedSlot(owner.current)
      if (release) { _waiting.delete(tryTake); _publish(); setGranted(true) }
    }
    tryTake()
    if (!release) { _waiting.add(tryTake); _publish() }
    return () => {
      _waiting.delete(tryTake)
      if (release) { const r = release; release = null; r() }
      _publish()
      setGranted(false)
    }
  }, [live])
  return live && granted ? PAINTED_SLOT_CLASS : ''
}
