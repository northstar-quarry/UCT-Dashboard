import { describe, it, expect, vi } from 'vitest'
import { createAdaptiveFrameLoop, IDLE_AFTER_FRAMES, IDLE_INTERVAL_MS } from './adaptiveFrameLoop'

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
    // frame; the observer's first delivery comes after this frame's layout and before its paint, and runs it there.
    // (2026-12-02, #3728: the delivery also measures the legend and the study stack, `measureChrome`, and a delivery for
    // them alone nudges the loop once instead of waking it) The invariant is unchanged: the delivery keeps the box, then
    // runs a first pass still waiting BEFORE it wakes or nudges anything, and a delivery for the container wakes the loop.
    const roAt = effect.indexOf('new ResizeObserver(')
    expect(roAt).toBeGreaterThan(0)
    const cb = effect.slice(roAt, effect.indexOf('ro.observe(container)', roAt))
    expect(cb).toMatch(/^new ResizeObserver\(\(entries\) => \{\s*readBox\(\); boxLive = true\r?\n/)
    const pending = cb.indexOf('if (loop.runPendingStart()) return')
    expect(pending).toBeGreaterThan(0)
    for (const call of ['wake()', 'loop.nudge()', 'loop.wake()']) {
      const first = cb.indexOf(call)
      if (first >= 0) expect(first, `${call} before the waiting first pass runs`).toBeGreaterThan(pending)
    }
    expect(cb.slice(pending)).toMatch(/const own = [^\n]*e\?\.target === container\)\s*if \(own\) wake\(\); else loop\.nudge\(\)/)
  })

  // ⚡ (2026-12-01, live open 46709388220: ~53k of ~54k product layout reads in 10 min on an idle 9-chart board were this
  // pass's container.clientHeight / clientWidth, read at the start of a frame)
  it('the chrome placement pass reads the container box its ResizeObserver kept, and a data change nudges it', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    const at = src.indexOf('let lastBottom = -1, lastTop = -1, lastRb = null, lastVl = null')
    const effect = src.slice(at, src.indexOf('}, [showRangeSelector, showVolLegend, verticalLegend', at))
    const tickSrc = effect.slice(effect.indexOf('const tick = () => {'), effect.indexOf('const loop = createAdaptiveFrameLoop'))
    expect(tickSrc.length).toBeGreaterThan(1000)
    // the pass itself reads no container size: only readBox does (in the observer's delivery, or before the first one)
    expect(tickSrc).not.toMatch(/container\.client(Width|Height)/)
    expect(effect).toContain('const readBox = () => { box = { w: container.clientWidth || 0, h: container.clientHeight || 0 } }')
    expect(tickSrc).toContain('const cur = boxLive && box ? box : (readBox(), box)')
    // a live tick's data change is a nudge (one pass), never a wake (three frames)
    expect(effect).toContain('s.subscribeDataChanged(nudge)')
    expect(effect).not.toContain('subscribeDataChanged(wake)')
  })
})

describe('nudge(): one measurement for a change that may have moved nothing (2026-12-01)', () => {
  const idleHarness = (tick) => {
    const h = harness(tick)
    h.loop.start()
    h.frames(IDLE_AFTER_FRAMES + 1)
    expect(h.loop.isIdle()).toBe(true)
    return h
  }
  it('an idle loop measures ONCE in the next frame and, the signature unchanged, stays on the safety timer', () => {
    const tick = vi.fn(() => 'still')
    const h = idleHarness(tick)
    const before = tick.mock.calls.length
    h.loop.nudge()
    expect(h.pendingFrames()).toBe(1)
    h.frame()
    expect(tick.mock.calls.length - before).toBe(1)
    expect(h.loop.isIdle()).toBe(true)
    expect(h.pendingFrames()).toBe(0)
    expect(h.pendingTimers()).toBe(1)
    // a stream of ticks: one measurement each, where wake() cost IDLE_AFTER_FRAMES (the pass, then the frames to settle)
    const b2 = tick.mock.calls.length
    for (let i = 0; i < 10; i++) { h.loop.nudge(); h.frame() }
    expect(tick.mock.calls.length - b2).toBe(10)
    const b3 = tick.mock.calls.length
    for (let i = 0; i < 10; i++) { h.loop.wake(); h.frame(); h.frame(); h.frame() }
    expect(tick.mock.calls.length - b3).toBe(10 * IDLE_AFTER_FRAMES)
  })
  it('a changed (or null) signature goes back to every frame, exactly as wake() does', () => {
    let v = 'a'
    const tick = vi.fn(() => v)
    const h = idleHarness(tick)
    v = 'b'
    h.loop.nudge()
    h.frame()
    expect(h.loop.isIdle()).toBe(false)
    expect(h.pendingFrames()).toBe(1)
    let w = 'x'
    const tick2 = vi.fn(() => w)
    const h2 = idleHarness(tick2)
    w = null
    h2.loop.nudge(); h2.frame()
    expect(h2.loop.isIdle()).toBe(false)
  })
  it('does nothing while the loop already runs every frame, or after stop()', () => {
    let n = 0
    const tick = vi.fn(() => String(n++))
    const h = harness(tick)
    h.loop.start()
    h.loop.nudge()
    expect(h.pendingFrames()).toBe(1)
    h.loop.stop()
    h.loop.nudge()
    expect(h.pendingFrames()).toBe(0)
    expect(h.pendingTimers()).toBe(0)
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

