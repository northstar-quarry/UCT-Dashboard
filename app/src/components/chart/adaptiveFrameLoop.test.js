import { describe, it, expect, vi } from 'vitest'
import { createAdaptiveFrameLoop, IDLE_AFTER_FRAMES, IDLE_INTERVAL_MS, PREPARE_TRIES } from './adaptiveFrameLoop'

// A fake clock with separate frame and timer queues, so "every frame" and "slow pass" are countable.
function harness(tick) {
  let now = 0
  let id = 0
  const frames = new Map()
  const timers = new Map()
  const loop = createAdaptiveFrameLoop({
    tick,
    raf: (fn) => { frames.set(++id, fn); return id },
    caf: (i) => frames.delete(i),
    setTimer: (fn, ms) => { timers.set(++id, { fn, at: now + ms }); return id },
    clearTimer: (i) => timers.delete(i),
  })
  const frame = () => { // run one display frame
    now += 16
    const due = [...frames.entries()]
    frames.clear()
    for (const [, fn] of due) fn()
    for (const [k, t] of [...timers]) if (t.at <= now) { timers.delete(k); t.fn() }
  }
  const frames$ = (n) => { for (let i = 0; i < n; i++) frame() }
  return { loop, frame, frames: frames$, pendingFrames: () => frames.size, pendingTimers: () => timers.size }
}

describe('createAdaptiveFrameLoop', () => {
  it('runs every frame while the measurement keeps changing', () => {
    let n = 0
    const tick = vi.fn(() => String(n++))
    const h = harness(tick)
    h.loop.start()
    h.frames(60)
    expect(tick).toHaveBeenCalledTimes(61)
    expect(h.loop.isIdle()).toBe(false)
  })

  it(`drops to a slow pass after ${IDLE_AFTER_FRAMES} identical frames`, () => {
    const tick = vi.fn(() => 'still')
    const h = harness(tick)
    h.loop.start()
    h.frames(IDLE_AFTER_FRAMES + 1)
    expect(h.loop.isIdle()).toBe(true)
    const before = tick.mock.calls.length
    h.frames(60) // ~1 s of frames
    const perSecond = tick.mock.calls.length - before
    expect(perSecond).toBeLessThanOrEqual(Math.ceil(1000 / IDLE_INTERVAL_MS))
    expect(perSecond).toBeGreaterThanOrEqual(3) // the safety pass still runs
  })

  it('a null signature (still settling) never counts as idle', () => {
    const tick = vi.fn(() => null)
    const h = harness(tick)
    h.loop.start()
    h.frames(100)
    expect(h.loop.isIdle()).toBe(false)
    expect(tick).toHaveBeenCalledTimes(101)
  })

  it('wake() returns to every-frame mode on the very next frame', () => {
    const tick = vi.fn(() => 'still')
    const h = harness(tick)
    h.loop.start()
    h.frames(IDLE_AFTER_FRAMES + 2)
    expect(h.loop.isIdle()).toBe(true)
    h.loop.wake()
    expect(h.loop.isIdle()).toBe(false)
    const before = tick.mock.calls.length
    h.frame()
    expect(tick.mock.calls.length).toBe(before + 1)
    expect(h.pendingTimers()).toBe(0) // the slow timer was cancelled, not doubled
  })

  it('wake() while already fast does not double-schedule', () => {
    let n = 0
    const tick = vi.fn(() => String(n++))
    const h = harness(tick)
    h.loop.start()
    h.loop.wake()
    h.loop.wake()
    expect(h.pendingFrames()).toBe(1)
  })

  it('a change caught by the slow pass returns to every frame', () => {
    let sig = 'a'
    const tick = vi.fn(() => sig)
    const h = harness(tick)
    h.loop.start()
    h.frames(IDLE_AFTER_FRAMES + 2)
    expect(h.loop.isIdle()).toBe(true)
    sig = 'b' // something moved that no trigger reported
    const seen = tick.mock.calls.length
    for (let i = 0; i < 40 && tick.mock.calls.length === seen; i++) h.frame()   // the slow pass sees it
    expect(tick.mock.calls.length).toBe(seen + 1)
    expect(h.loop.isIdle()).toBe(false)
    expect(h.pendingFrames()).toBe(1)   // every frame again, until it settles (IDLE_AFTER_FRAMES identical)
  })

  it('stop() cancels everything, and a throwing tick does not kill the loop', () => {
    let calls = 0
    const tick = vi.fn(() => { calls++; if (calls === 2) throw new Error('boom'); return 'x' })
    const h = harness(tick)
    h.loop.start()
    h.frames(5)
    expect(tick.mock.calls.length).toBeGreaterThan(2)
    h.loop.stop()
    expect(h.pendingFrames()).toBe(0)
    expect(h.pendingTimers()).toBe(0)
    const after = tick.mock.calls.length
    h.frames(30)
    h.loop.wake()
    h.frames(5)
    expect(tick.mock.calls.length).toBe(after)
  })
})

describe('start({ inFrame: true }): the first measurement waits for the frame, not the caller', () => {
  it('measures nothing synchronously, then once in the next frame, then every frame as before', () => {
    let n = 0
    const tick = vi.fn(() => String(n++))
    const h = harness(tick)
    h.loop.start({ inFrame: true })
    expect(tick).toHaveBeenCalledTimes(0) // no layout read inside the caller (a React commit)
    expect(h.pendingFrames()).toBe(1)
    h.frame()
    expect(tick).toHaveBeenCalledTimes(1)
    h.frames(10)
    expect(tick).toHaveBeenCalledTimes(11)
  })

  it('runPendingStart() takes a waiting first measurement NOW, once (the ResizeObserver delivery, before paint)', () => {
    const tick = vi.fn(() => 'x')
    const h = harness(tick)
    h.loop.start({ inFrame: true })
    expect(h.loop.runPendingStart()).toBe(true)
    expect(tick).toHaveBeenCalledTimes(1)
    expect(h.pendingFrames()).toBe(1) // the next frame's pass, not a second copy of the first
    expect(h.loop.runPendingStart()).toBe(false) // nothing waits any more
    h.frame()
    expect(tick).toHaveBeenCalledTimes(2)
  })

  it('once the frame has run it, runPendingStart() does nothing; wake() while it waits does not double-schedule', () => {
    const tick = vi.fn(() => 'x')
    const h = harness(tick)
    h.loop.start({ inFrame: true })
    h.loop.wake()
    expect(h.pendingFrames()).toBe(1)
    h.frame()
    expect(h.loop.runPendingStart()).toBe(false)
    expect(tick).toHaveBeenCalledTimes(1)
  })

  it('stop() before the frame cancels the waiting measurement, and runPendingStart() cannot revive it', () => {
    const tick = vi.fn(() => 'x')
    const h = harness(tick)
    h.loop.start({ inFrame: true })
    h.loop.stop()
    expect(h.pendingFrames()).toBe(0)
    expect(h.loop.runPendingStart()).toBe(false)
    h.frames(5)
    expect(tick).toHaveBeenCalledTimes(0)
  })

  it('a plain start() is unchanged: the first measurement is synchronous', () => {
    const tick = vi.fn(() => 'x')
    const h = harness(tick)
    h.loop.start()
    expect(tick).toHaveBeenCalledTimes(1)
    expect(h.loop.runPendingStart()).toBe(false)
  })
})

describe('StockChart uses the adaptive loop for its chrome placement', () => {
  it('no unconditional per-frame re-arm of the placement tick remains', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    // Chrome placement, the extended-hours chip glue and the chip placement: all adaptive (each with the board
    // keep-alive's pause gate since #2901: boardVisibility.js `boardLoopGate`).
    expect((src.match(/createAdaptiveFrameLoop\(\{ tick(, gate: boardLoopGate\(boardVisibilityRef\.current\))? \}\)/g) || []).length).toBeGreaterThanOrEqual(3)
    // No loop re-arms itself every frame unconditionally. (The price-fade loop is finite: it
    // re-arms only `if (p < 1)` into `fadeRafRef`, and this pattern deliberately does not match it.)
    expect(src).not.toMatch(/\braf\s*=\s*requestAnimationFrame\(tick\)/)
    // the wakes that keep a divider drag frame-accurate
    for (const w of ["'pointermove'", 'subscribeVisibleLogicalRangeChange(wake)', 'new ResizeObserver(wake)', 'subscribeDataChanged(wake)']) {
      expect(src).toContain(w)
    }
    // ...and never a crosshair subscription: the chart keeps exactly two (legendFromDefinitions).
    expect(src).not.toContain('subscribeCrosshairMove(wake)')
  })

  it('the chrome placement loop starts in the frame, and its ResizeObserver takes a first pass still waiting', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    const at = src.indexOf('let lastBottom = -1, lastTop = -1, lastRb = null, lastVl = null')
    expect(at).toBeGreaterThan(0)
    const effect = src.slice(at, src.indexOf('}, [showRangeSelector, showVolLegend, verticalLegend', at))
    expect(effect).toContain('loop.start({ inFrame: true })')
    // the safety net: an effect run inside an animation frame (a flushSync from a frame callback) asks for the NEXT
    // frame; the observer's first delivery comes after this frame's layout and before its paint, and runs it there
    expect(effect).toMatch(/new ResizeObserver\(\(\) => \{ if \(!loop\.runPendingStart\(\)\) wake\(\) \}\)/)
  })
})

describe('the shared frame chain (2026-11-29: a hover must not leave a frame loop running)', () => {
  it('IDLE_AFTER_FRAMES is 2: a loop still for two frames leaves the frame chain', () => {
    expect(IDLE_AFTER_FRAMES).toBe(2)
  })

  it('however many loops are awake, a frame carries ONE requestAnimationFrame; none once they are still', async () => {
    const { sharedRaf, sharedCaf, _sharedPending } = await import('./adaptiveFrameLoop')
    const asked = []
    const real = globalThis.requestAnimationFrame, realC = globalThis.cancelAnimationFrame
    let q = []
    globalThis.requestAnimationFrame = (fn) => { asked.push(1); q.push(fn); return asked.length }
    globalThis.cancelAnimationFrame = () => { q = [] }
    const frame = () => { const due = q; q = []; for (const f of due) f(0) }
    try {
      // three charts' loops woken by one pointer move (the default raf: the shared chain)
      let n = 0
      const sigs = [() => String(n), () => 'still', () => 'still']
      const loops = sigs.map((tick) => createAdaptiveFrameLoop({ tick, setTimer: () => 0, clearTimer: () => {} }))
      for (const l of loops) l.start({ inFrame: true })
      expect(asked.length).toBe(1)
      n = 1; frame()
      expect(asked.length).toBe(2)                  // the next frame: one request for all three
      n = 2; frame()
      expect(asked.length).toBe(3)
      frame(); frame(); frame()                    // the first loop is still now too
      const settled = asked.length
      frame(); frame()
      expect(asked.length).toBe(settled)           // nothing awake: no requestAnimationFrame at all
      expect(_sharedPending()).toBe(0)
      // sharedCaf drops one request; the chain goes when nothing is left on it
      const a = sharedRaf(() => {}), b = sharedRaf(() => {})
      sharedCaf(a); expect(_sharedPending()).toBe(1)
      sharedCaf(b); expect(_sharedPending()).toBe(0)
      expect(q.length).toBe(0)
      for (const l of loops) l.stop()
    } finally {
      globalThis.requestAnimationFrame = real; globalThis.cancelAnimationFrame = realC
    }
  })

  it('a throwing callback on the shared chain does not stop the others', async () => {
    const { sharedRaf } = await import('./adaptiveFrameLoop')
    const real = globalThis.requestAnimationFrame
    let q = []
    globalThis.requestAnimationFrame = (fn) => { q.push(fn); return 1 }
    try {
      const ran = []
      sharedRaf(() => { throw new Error('boom') })
      sharedRaf(() => ran.push('b'))
      const due = q; q = []; for (const f of due) f(0)
      expect(ran).toEqual(['b'])
    } finally { globalThis.requestAnimationFrame = real }
  })
})


// (2026-11-29, the arrow profile 46324869901: the placement tick ran 13-17 ms inside the frame that showed every flip)
// A PARKED LOOP IS PLACED WHILE HIDDEN, AND A FLIP DOES NOT MEASURE IN ITS FIRST FRAME
describe('prepared while hidden', () => {
  function gated(tick) {
    let id = 0
    const frames = new Map()
    const paints = []
    const subs = new Set()
    const G = { hidden: true, paused: () => G.hidden, subscribe: (cb) => { subs.add(cb); return () => subs.delete(cb) } }
    const loop = createAdaptiveFrameLoop({
      tick,
      raf: (fn) => { frames.set(++id, fn); return id },
      caf: (i) => frames.delete(i),
      setTimer: () => ++id,
      clearTimer: () => {},
      gate: G,
      afterPaint: (fn) => { paints.push(fn); return () => false },
    })
    const frame = () => { const due = [...frames.values()]; frames.clear(); for (const fn of due) fn() }
    const paint = () => { const due = paints.splice(0); for (const fn of due) fn() }
    const show = () => { G.hidden = false; for (const cb of [...subs]) cb() }
    return { loop, frame, paint, show, G, pendingFrames: () => frames.size, pendingPaints: () => paints.length }
  }

  it('P1 (red first) a wake while parked places the hidden chart once, after a paint, never in a frame', () => {
    const tick = vi.fn(() => 'placed')
    const h = gated(tick)
    h.loop.start()                 // parks: hidden
    expect(tick).toHaveBeenCalledTimes(0)
    h.loop.wake()                  // the hidden chart's data changed
    expect(h.pendingFrames()).toBe(0)
    expect(h.pendingPaints()).toBe(1)
    h.paint()
    expect(tick).toHaveBeenCalledTimes(1)
    h.frame(); h.paint()
    expect(tick).toHaveBeenCalledTimes(1)   // one pass, then parked again
  })

  it('P2 (red first) a prepared loop shown: no measurement in the first frame, one after it was painted', () => {
    const tick = vi.fn(() => 'placed')
    const h = gated(tick)
    h.loop.start(); h.loop.wake(); h.paint()
    expect(tick).toHaveBeenCalledTimes(1)
    h.show()                       // the flip
    expect(h.pendingFrames(), 'the flip frame measures again').toBe(0)
    h.frame()
    expect(tick).toHaveBeenCalledTimes(1)
    h.paint()
    expect(tick).toHaveBeenCalledTimes(2)
  })

  it('P3 a loop never prepared keeps the rule: shown, it measures in the next frame (nothing drawn unplaced)', () => {
    const tick = vi.fn(() => 'placed')
    const h = gated(tick)
    h.loop.start()
    h.show()
    expect(h.pendingFrames()).toBe(1)
    h.frame()
    expect(tick).toHaveBeenCalledTimes(1)
  })

  it('P4 a hidden pass still settling (null) retries after another paint, at most PREPARE_TRIES times; unsettled is not prepared', () => {
    const tick = vi.fn(() => null)
    const h = gated(tick)
    h.loop.start(); h.loop.wake()
    for (let i = 0; i < 10; i++) h.paint()
    expect(tick).toHaveBeenCalledTimes(PREPARE_TRIES)
    h.show()
    expect(h.pendingFrames(), 'an unsettled placement must be measured in the first frame').toBe(1)
  })

  it('P5 a change after the hidden pass makes it stale: the next wake places again before the flip may skip a frame', () => {
    let v = 0
    const tick = vi.fn(() => `p${v}`)
    const h = gated(tick)
    h.loop.start(); h.loop.wake(); h.paint()
    v = 1
    h.loop.wake()                  // stale until placed again
    h.show()                       // flip before the new pass ran
    expect(h.pendingFrames(), 'a stale placement was trusted').toBe(1)
  })
})
