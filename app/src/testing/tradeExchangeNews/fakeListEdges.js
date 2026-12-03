// A stand-in for the browser's IntersectionObserver over the news tape's two list edges
// (`[data-edge="top"]` / `[data-edge="end"]`), for the widget tests. jsdom lays nothing out, so the test
// states where the reader is (`world`) and the fake answers like the browser does: once when an edge is first
// observed (or observed afresh), then only when an answer CHANGES, after the frame (a timer here, never inside the
// call that moved things).
//   world.top.at   the top edge is within the 3 px band (the reader is at the top)
//   world.top.near the top edge is within NEAR_END_PX of the view
//   world.end.near the end edge is within NEAR_END_PX of the view
//   world.shown    false = the list is not laid out (its board hidden by CSS): as a browser does, every edge then
//                  answers "not intersecting" with an empty box (width 0)
//   world.width    the list's laid-out width (100). 0 with `shown`: a list squeezed to no width, whose zero-area edges
//                  can still answer "intersecting" (edge-inclusive): the tape must not act on a box it cannot see.
//                  Widening it again changes no answer, so (as in a browser) it notifies nobody by itself
// Anything else observed (the tape's time blocks) gets no answer: they stay rendered.
// `{ fromScroll: true }`: for the tests that drive the list by `scroll` events, the answers are worked out from the
// list's own (mocked) geometry each time it scrolls, with the tape's old rule (at the top: scrollTop < 4; near the
// top: scrollTop < 900; near the end: scrollTop + clientHeight >= scrollHeight - 900). Those reads are the FAKE
// browser's, so a test counting the widget's layout reads uses the default (stated) mode instead.
// The suite's setup (src/test-setup.js) installs an IntersectionObserver that never answers: without this fake the
// tape's edges stay silent, as in a browser that never lays the list out.
import { act } from '@testing-library/react'
import { vi } from 'vitest'

let previous = null

export function installFakeListEdges({ fromScroll = false } = {}) {
  previous?.uninstall()                                           // one fake per test: the last test's listener goes
  const world = { top: { at: true, near: true }, end: { near: false }, shown: true, width: 100, observers: [], observed: 0 }
  const NEAR = 900
  const measure = (root) => ({
    top: { at: root.scrollTop < 4, near: root.scrollTop < NEAR },
    end: { near: root.scrollTop + root.clientHeight >= root.scrollHeight - NEAR },
  })
  let queued = false
  const frame = () => {
    if (queued) return
    queued = true
    setTimeout(() => {
      queued = false
      act(() => { for (const io of world.observers) io.deliver() })
    }, 0)
  }
  class FakeIntersectionObserver {
    constructor(cb, opts = {}) { this.cb = cb; this.opts = opts; this.last = new Map(); world.observers.push(this) }
    answer(t) {
      const e = (fromScroll && this.opts.root ? measure(this.opts.root) : world)[t.dataset.edge]
      return String(this.opts.rootMargin || '').startsWith('3px') ? !!e.at : !!e.near
    }
    observe(t) {
      if (!t?.dataset?.edge) return
      world.observed++
      this.last.set(t, undefined)
      frame()
    }
    unobserve(t) { this.last.delete(t) }
    disconnect() { this.last.clear() }
    takeRecords() { return [] }
    deliver() {
      const entries = []
      for (const [t, prev] of this.last) {
        const shown = world.shown !== false
        const now = shown && this.answer(t)
        const width = shown ? world.width : 0
        // as a real IntersectionObserver: a change of the box alone notifies nobody, only a change of the answer (or
        // observing afresh, which always answers once)
        if (now === prev) continue
        this.last.set(t, now)
        entries.push({ target: t, isIntersecting: now, boundingClientRect: { width, height: 0, top: 0, bottom: 0 } })
      }
      if (entries.length) this.cb(entries, this)
    }
  }
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
  if (fromScroll) {
    const onScroll = (e) => { if (world.observers.some((io) => io.opts.root === e.target)) frame() }
    document.addEventListener('scroll', onScroll, true)
    world.uninstall = () => document.removeEventListener('scroll', onScroll, true)
  } else world.uninstall = () => {}
  // the reader moved: state where they are now, and the browser answers after the frame
  world.move = (next) => {
    if (next.top) world.top = { ...world.top, ...next.top }
    if (next.end) world.end = { ...world.end, ...next.end }
    if (next.shown != null) world.shown = next.shown
    if (next.width != null) world.width = next.width
    frame()
  }
  previous = world
  return world
}
