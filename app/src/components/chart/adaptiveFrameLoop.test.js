import { describe, it, expect, vi } from 'vitest'
import { createAdaptiveFrameLoop, IDLE_AFTER_FRAMES, IDLE_INTERVAL_MS, PREPARE_TRIES, PREPARE_MIN_GAP_MS } from './adaptiveFrameLoop'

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
    expect((src.match(/createAdaptiveFrameLoop\(\{ tick(, gate: boardLoopGate\(boardVisibilityRef\.current\)(, prepare: true)?)? \}\)/g) || []).length).toBeGreaterThanOrEqual(3)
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
    // (2026-12-02, 6c33973dba: the observer also measures the legend and the study stack, and a resize of only those
    // nudges one pass) its delivery still reads the box first, runs a pending first pass BEFORE anything else wakes, and a
    // resize of the container itself wakes the loop
    const obs = effect.slice(effect.indexOf('new ResizeObserver('), effect.indexOf('ro.observe(container)'))
    expect(obs.length).toBeGreaterThan(0)
    expect(obs).toMatch(/^new ResizeObserver\(\(entries\) => \{\s*readBox\(\); boxLive = true/)
    const pending = obs.indexOf('if (loop.runPendingStart()) return')
    expect(pending).toBeGreaterThan(0)
    expect(obs.indexOf('wake()')).toBeGreaterThan(pending)
    expect(obs.indexOf('loop.nudge()')).toBeGreaterThan(pending)
    expect(obs).toMatch(/e\?\.target === container/)
    expect(obs).toMatch(/if \(own\) wake\(\); else loop\.nudge\(\)/)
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


// (2026-11-29, the arrow profile 46324869901: the placement tick ran 13-17 ms inside the frame that showed every flip)
// A PARKED LOOP ABOUT TO BE SHOWN IS PLACED WHILE HIDDEN, AND A FLIP DOES NOT MEASURE IN ITS FIRST FRAME
describe('prepared while hidden', () => {
  function gated(tick, { preparable = true, hidden = false, optIn = true } = {}) {
    let id = 0
    let clock = 0
    const frames = new Map()
    const timers = new Map()
    const paints = []
    const subs = new Set()
    const G = { hidden: true, paused: () => G.hidden, subscribe: (cb) => { subs.add(cb); return () => subs.delete(cb) }, preparable: () => preparable }
    const loop = createAdaptiveFrameLoop({
      tick,
      raf: (fn) => { frames.set(++id, fn); return id },
      caf: (i) => frames.delete(i),
      setTimer: (fn, ms) => { timers.set(++id, { fn, at: clock + ms }); return id },
      clearTimer: (i) => timers.delete(i),
      gate: G,
      prepare: optIn,
      afterPaint: (fn) => { paints.push(fn); return () => false },
      now: () => clock,
      docHidden: () => hidden,
    })
    const frame = () => { const due = [...frames.values()]; frames.clear(); for (const fn of due) fn() }
    const paint = () => { const due = paints.splice(0); for (const fn of due) fn() }
    const wait = (ms) => { clock += ms; for (const [k, t] of [...timers]) if (t.at <= clock) { timers.delete(k); t.fn() } }
    const show = () => { G.hidden = false; for (const cb of [...subs]) cb() }
    const settle = () => { for (let i = 0; i < 6; i++) paint() }
    return { loop, frame, paint, settle, wait, show, G, pendingFrames: () => frames.size, pendingPaints: () => paints.length }
  }

  it('P1 (red first) a wake while parked places the hidden chart after paints (two identical passes), never in a frame', () => {
    const tick = vi.fn(() => 'placed')
    const h = gated(tick)
    h.loop.start()
    expect(tick).toHaveBeenCalledTimes(0)
    h.loop.wake()
    expect(h.pendingFrames()).toBe(0)
    h.settle()
    expect(tick).toHaveBeenCalledTimes(2)
    expect(h.loop.isPrepared()).toBe(true)
    h.frame(); h.paint()
    expect(tick).toHaveBeenCalledTimes(2)
  })

  it('P2 (red first) a prepared loop shown: no measurement in the first frame, one after it was painted', () => {
    const tick = vi.fn(() => 'placed')
    const h = gated(tick)
    h.loop.start(); h.loop.wake(); h.settle()
    h.show()
    expect(h.pendingFrames(), 'the flip frame measures again').toBe(0)
    h.frame()
    expect(tick).toHaveBeenCalledTimes(2)
    h.paint()
    expect(tick).toHaveBeenCalledTimes(3)
  })

  it('P3 a loop never prepared keeps the rule: shown, it measures in the next frame', () => {
    const tick = vi.fn(() => 'placed')
    const h = gated(tick)
    h.loop.start()
    h.show()
    expect(h.pendingFrames()).toBe(1)
  })

  it('P4 a hidden pass still settling (null) retries, bounded; unsettled is not prepared', () => {
    const tick = vi.fn(() => null)
    const h = gated(tick)
    h.loop.start(); h.loop.wake(); h.settle()
    expect(tick).toHaveBeenCalledTimes(PREPARE_TRIES)
    h.show()
    expect(h.pendingFrames()).toBe(1)
  })

  it('P5 a change after the hidden pass (a wake) is not trusted before it is placed again', () => {
    let v = 0
    const h = gated(vi.fn(() => `p${v}`))
    h.loop.start(); h.loop.wake(); h.settle()
    v = 1
    h.loop.wake()
    h.show()
    expect(h.pendingFrames()).toBe(1)
  })

  it('F1 (red first) an input changed WITHOUT a wake (a commit invalidates): the flip measures in its first frame', () => {
    const h = gated(vi.fn(() => 'placed'))
    h.loop.start(); h.loop.wake(); h.settle()
    expect(h.loop.isPrepared()).toBe(true)
    h.loop.invalidate()
    h.show()
    expect(h.pendingFrames(), 'a stale placement was trusted after a commit').toBe(1)
  })

  it('F2 (red first) a then b is not settled: two different passes leave it unprepared', () => {
    let k = 0
    const h = gated(vi.fn(() => (k++ % 2 ? 'b' : 'a')))
    h.loop.start(); h.loop.wake(); h.settle()
    expect(h.loop.isPrepared()).toBe(false)
    h.show()
    expect(h.pendingFrames()).toBe(1)
  })

  it('F3 (red first) only a preparable handle (the shown-next slot) is placed while hidden; and at most one pass per gap', () => {
    const t1 = vi.fn(() => 'x')
    const kept = gated(t1, { preparable: false })
    kept.loop.start(); kept.loop.wake(); kept.settle()
    expect(t1).toHaveBeenCalledTimes(0)
    const t2 = vi.fn(() => 'x')
    const slot = gated(t2)
    slot.loop.start(); slot.loop.wake(); slot.settle()
    const n = t2.mock.calls.length
    slot.loop.wake(); slot.settle()          // a live tick right after: waits for the gap
    expect(t2.mock.calls.length).toBe(n)
    slot.wait(PREPARE_MIN_GAP_MS); slot.settle()
    expect(t2.mock.calls.length).toBeGreaterThan(n)
  })

  it('F4 a hidden document never takes the prepared path', () => {
    const t = vi.fn(() => 'x')
    const h = gated(t, { hidden: true })
    h.loop.start(); h.loop.wake(); h.settle()
    expect(t).toHaveBeenCalledTimes(0)
    h.show()
    expect(h.pendingFrames()).toBe(1)
  })

  it('F5a a visible wake during the post-flip wait takes the next frame, and the after-paint pass does not run twice', () => {
    const t = vi.fn(() => 'x')
    const h = gated(t)
    h.loop.start(); h.loop.wake(); h.settle()
    const n = t.mock.calls.length
    h.show(); h.loop.wake()
    expect(h.pendingFrames()).toBe(1)
    h.frame(); h.paint()
    expect(t.mock.calls.length).toBe(n + 1)
  })

  it('F5b stop() with a prepare pending runs nothing', () => {
    const t = vi.fn(() => 'x')
    const h = gated(t)
    h.loop.start(); h.loop.wake(); h.loop.stop(); h.settle()
    expect(t).toHaveBeenCalledTimes(0)
  })

  it('F5c the gate opening with a prepare pending: not prepared, so the flip measures in the next frame, and the pending pass is dropped', () => {
    const t = vi.fn(() => 'x')
    const h = gated(t)
    h.loop.start(); h.loop.wake()
    h.show()
    expect(h.pendingFrames()).toBe(1)
    h.frame(); h.settle()
    expect(t).toHaveBeenCalledTimes(1)
  })

  it('F5d start() while parked after a prepare parks again and keeps nothing stale', () => {
    const t = vi.fn(() => 'x')
    const h = gated(t)
    h.loop.start(); h.loop.wake(); h.settle()
    h.loop.start()
    expect(h.loop.isPrepared()).toBe(false)
    h.show()
    expect(h.pendingFrames()).toBe(1)
  })
})

describe('StockChart tells its loops a commit made a hidden placement stale (review of #3339, F1)', () => {
  it('F1s (red first) every gated loop is registered, and a no-deps layout effect invalidates them all on each commit', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    const gated = (src.match(/createAdaptiveFrameLoop\(\{ tick, gate: boardLoopGate\(boardVisibilityRef\.current\), prepare: true \}\)\n\s+frameLoopsRef\.current\.add\(loop\)/g) || []).length
    expect(gated, 'a preparing loop not registered for invalidation').toBe((src.match(/prepare: true \}\)/g) || []).length)
    expect(gated).toBeGreaterThanOrEqual(3)
    expect(src).toMatch(/useLayoutEffect\(\(\) => \{ for \(const l of frameLoopsRef\.current\) \{ try \{ l\.invalidate\(\) \} catch \{[^}]*\} \} \}\)/)
  })
})

describe('review of #3339 (ea8056e): R1a, R2, R3', () => {
  const fakes = (paints) => ({ raf: () => 1, caf: () => {}, setTimer: () => 2, clearTimer: () => {}, afterPaint: (fn) => { paints.push(fn); return () => false }, now: () => 0, docHidden: () => false })
  const drain = (paints) => { for (let i = 0; i < 6; i++) { const due = paints.splice(0); for (const fn of due) fn() } }
  it('R1a (red first) a hidden commit re-arms: invalidate() while parked places it again after paints', () => {
    const paints = []
    const G = { paused: () => true, subscribe: () => () => {}, preparable: () => true }
    const loop = createAdaptiveFrameLoop({ tick: vi.fn(() => 'p'), gate: G, prepare: true, ...fakes(paints) })
    loop.start()
    loop.invalidate()
    drain(paints)
    expect(loop.isPrepared(), 'a hidden commit left the chart unplaced').toBe(true)
  })

  it('R2 (red first) a gated loop that did not opt in is never placed while hidden', () => {
    const paints = []
    const tick = vi.fn(() => 'p')
    const G = { paused: () => true, subscribe: () => () => {}, preparable: () => true }
    const loop = createAdaptiveFrameLoop({ tick, gate: G, ...fakes(paints) })
    loop.start(); loop.wake(); loop.invalidate()
    drain(paints)
    expect(tick).not.toHaveBeenCalled()
  })

  it('R3 (red first) the REAL boardLoopGate: a hidden slot on a SHOWN board is preparable; on a hidden kept board, or shown, it is not', async () => {
    const { createBoardVisibility, boardLoopGate } = await import('./boardVisibility')
    const board = createBoardVisibility({ layer: true, kept: true })
    const slot = createBoardVisibility({ layer: true, current: true, parent: board })
    const g = boardLoopGate(slot)
    slot.set('hidden')
    expect(g.preparable(), 'the shadow slot of a shown board').toBe(true)
    board.set('hidden')
    expect(g.preparable(), 'a slot on a hidden kept board was prepared').toBe(false)
    board.set('visible'); slot.set('visible')
    expect(g.preparable(), 'the shown slot').toBe(false)
  })
})
