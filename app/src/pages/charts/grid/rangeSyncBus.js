// ⭐ The multi-chart DATE-RANGE sync bus (owner 2026-12-27: "charts should be ultra smooth when dragging and moving
// around whether sync is on or not").
//
// Two rules keep a synced drag / wheel-zoom smooth:
//
// 1. ONE DRIVER AT A TIME. The chart the member's hand is on (claimed on pointer-down / wheel, or the first to send)
//    drives; a send from any other chart while the driver is still moving (inside DRIVER_HOLD_MS of its last send or
//    claim) is dropped. A follower that lands a hair off the sender's view (a clamp, fewer bars, rounding) used to
//    send that view back, and the chart under the hand jumped under the cursor every few frames — the "glitchy" drag.
//
// 2. FOLLOWERS MOVE ONCE A FRAME, AND ONLY WHEN SEEN. `followRange` hands a chart the LATEST view at the next animation
//    frame (a wheel or pointer burst sends several per frame; each one re-laid every chart in the grid inside the
//    driver's own event), and holds it while the chart is hidden (the grid behind a maximized chart is only
//    `visibility: hidden`, so it still drew every move) until it is shown again.

export const DRIVER_HOLD_MS = 250

const clock = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())

export function createRangeSyncBus({ now = clock } = {}) {
  const listeners = new Set()
  let driver = null
  let driverAt = -Infinity
  const busy = (id, t) => driver != null && driver !== id && t - driverAt < DRIVER_HOLD_MS
  return {
    /** The member put a hand on this chart: it drives from now on, whatever was moving before. */
    claim(sourceId) { driver = sourceId; driverAt = now() },
    /** Send a view. Returns false when another chart is driving (this send is an echo, or a straggler). */
    emit(sourceId, payload) {
      const t = now()
      if (busy(sourceId, t)) return false
      driver = sourceId
      driverAt = t
      listeners.forEach((fn) => fn({ sourceId, payload }))
      return true
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
}

/**
 * Follow the bus for one chart: `apply(payload)` runs at most once a frame with the newest view from another chart,
 * and never while `isHidden()`; a view held while hidden lands on `flush()` (call it when the chart is shown again).
 * Returns { off, flush }.
 */
export function followRange(bus, selfId, apply, {
  isHidden = () => false,
  raf = (fn) => requestAnimationFrame(fn),
  cancelRaf = (id) => cancelAnimationFrame(id),
} = {}) {
  let pending = null
  let frame = 0
  const run = () => {
    frame = 0
    if (!pending || isHidden()) return
    const p = pending
    pending = null
    apply(p)
  }
  const schedule = () => { if (!frame && pending && !isHidden()) frame = raf(run) }
  const off = bus.subscribe(({ sourceId, payload }) => {
    if (sourceId === selfId()) return
    pending = payload
    schedule()
  })
  return {
    off() { off(); if (frame) cancelRaf(frame); frame = 0; pending = null },
    flush: schedule,
  }
}
