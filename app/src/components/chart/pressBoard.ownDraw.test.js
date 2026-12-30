// ⭐⭐ (2026-12-29, `uct.press.ownDraw`; the review of #6710: on three charts at normal speed 75 of 76 clicks refused 'stale' came
// within 250 ms after a long frame that was the hover's OWN drawing of the row's hidden charts) A SMALL BOARD'S OWN HIDDEN DRAWING
// DOES NOT HOLD THE SERVER'S ANSWER BACK. The page-busy rule (pressBoard) left the answer's re-render of the aimed layers for
// input quiet, past the click. Asked here through the real feed (boardVisibility forwardWhileCurrent), right after an input.
//   OD1 the measured frame (68 ms, 50 of them the task the charts drew in): the answer is drawn after the next frame
//   OD2 CONTROL the switch off: held for input quiet, as before; the draw is not even noted
//   OD3 CONTROL a long frame of anything else, before or after the drawing's, holds it; so does one frame with a drawing and 50 ms
//       or more of other work (`mixed`); one that ended before the window does not
//   OD4 only a layer a list row aimed: a timeframe button's keeps the rule
//   OD5 only a board of up to PRESS_RENDER_MAX_CHARTS linked charts; other widgets' charts do not count against it
//   OD6 never on a measured slow device
//   OD7 a browser with long TASKS alone: the task that drew is the drawing, another is not
//   OD8 every other reader of the clock is unchanged: the press's own pre-render, a staged step, the typed lanes
//   OD9 three charts' answers are three tasks: a click waiting is taken between them
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createBoardVisibility, forwardWhileCurrent, noteBoardInput, notePressRenderCost, HIDDEN_QUIET_MS, __resetHiddenFeedForTests, __resetKeptCatchUpForTests, __resetPressRenderForTests } from './boardVisibility'
import * as pb from './pressBoard'
import { __setPressOwnDrawForTests } from './pressSwitch'

let hadRaf
const offs = []
beforeEach(() => {
  vi.useFakeTimers(); __resetHiddenFeedForTests(); __resetKeptCatchUpForTests(); __resetPressRenderForTests(); pb.__resetPressBoardForTests()
  __setPressOwnDrawForTests(true)
  hadRaf = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame]
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16)
  globalThis.cancelAnimationFrame = (h) => clearTimeout(h)
})
afterEach(() => {
  for (const f of offs.splice(0)) f()
  ;[globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame] = hadRaf
  __setPressOwnDrawForTests(null); __resetPressRenderForTests(); pb.__resetPressBoardForTests(); vi.useRealTimers()
})
const FRAME = 20
const board = (n, sym = 'AAA') => { for (let i = 0; i < n; i++) offs.push(pb.registerPressChart(() => sym)) }
const layer = (o = {}) => { const v = createBoardVisibility({ layer: true, current: true }); v.set('hidden'); v.hot = true; v.pressUntil = v.rowAimUntil = performance.now() + 1500; return Object.assign(v, o) }
/** A long frame that ended just now, its scripts as [start in it, length]; the charts drew `drew` ms into it. */
const frame = ({ dur = 68, scripts = [[4, 50]], drew = 48, center = 'AAA', kind = 'loaf', ago = 0 } = {}) => {
  const s = performance.now() - ago - dur
  if (drew != null) pb.noteRowDrawn(center, s + drew)
  pb.__takeLongFramesForTests([{ startTime: s, duration: dur, ...(kind === 'loaf' ? { scripts: scripts.map(([a, d]) => ({ startTime: s + a, duration: d })) } : {}) }])
}
/** The answer lands on `v` now, right after an input: is it drawn after the next frame ('now'), or held for input quiet? */
async function answered(v = layer()) {
  const notify = vi.fn()
  const f = forwardWhileCurrent(v, notify, undefined, { smallFromShown: () => false })
  noteBoardInput()
  f.cb()
  await vi.advanceTimersByTimeAsync(FRAME)
  const now = notify.mock.calls.length
  await vi.advanceTimersByTimeAsync(HIDDEN_QUIET_MS + 400)
  expect(notify, 'NON-VACUITY: it is drawn in the end').toHaveBeenCalledTimes(1)
  f.stop()
  return now ? 'now' : 'held'
}
const counts = () => ({ ...pb.ownDrawStats() })

describe('a small board\'s own hidden drawing', () => {
  beforeEach(async () => { await vi.advanceTimersByTimeAsync(5000) })
  it('OD1 the measured frame: the answer is drawn after the next frame', async () => {
    board(3); frame()
    const v = layer()
    expect(await answered(v)).toBe('now')
    expect(counts()).toEqual({ frames: 1, mixed: 0, let: 1, ready: 0 })
    expect(v.ownLet).toBe(true)
  })
  it('OD2 CONTROL the switch off: held, as before', async () => {
    __setPressOwnDrawForTests(false)
    board(3); frame()
    expect(await answered()).toBe('held')
    expect(counts()).toEqual({ frames: 0, mixed: 0, let: 0, ready: 0 })
    // ...and turned off on an open page (the server's kill) after a drawing was noted
    __setPressOwnDrawForTests(true); frame(); __setPressOwnDrawForTests(false)
    expect(counts().frames, 'NON-VACUITY: noted').toBe(1)
    expect(await answered(), 'off since').toBe('held')
  })
  it('OD3 CONTROL a long frame of anything else holds it', async () => {
    board(3)
    frame({ drew: null })
    expect(await answered(), 'nothing drew').toBe('held')
    frame({ ago: 70 }); frame({ drew: null, dur: 60, scripts: [[0, 55]] })
    expect(await answered(), 'another long frame after the drawing\'s').toBe('held')
    frame({ dur: 110, scripts: [[2, 45], [50, 58]], drew: 40 })
    expect(await answered(), 'one frame: 45 of drawing, 65 of the rest').toBe('held')
    expect(counts().mixed).toBe(1)
    frame({ dur: 94, scripts: [[2, 45], [50, 40]], drew: 40 })
    expect(await answered(), 'one frame: 45 of drawing, 49 of the rest').toBe('now')
    frame({ drew: null, ago: 260 }); frame()
    expect(await answered(), 'the other one ended before the window').toBe('now')
    frame({ drew: null, ago: 240 }); frame()
    expect(await answered(), 'the other one is inside it').toBe('held')
  })
  it('OD4 only a layer a list row aimed', async () => {
    board(3); frame()
    expect(await answered(layer({ rowAimUntil: undefined }))).toBe('held')
    frame()
    expect(await answered(layer({ rowAimUntil: performance.now() - 1 })), 'an aim that is over').toBe('held')
  })
  it('OD5 only a board of up to three linked charts', async () => {
    board(3); board(2, 'ZZZ'); frame()
    expect(await answered(), 'three on this symbol, two on another').toBe('now')
    board(1); frame()
    expect(pb.pressChartsFor('AAA')).toBe(pb.PRESS_RENDER_MAX_CHARTS + 1)
    pb.__resetPressBoardForTests(); frame()
    expect(await answered(), 'four').toBe('held')
  })
  it('OD6 never on a measured slow device', async () => {
    for (let i = 0; i < 5; i++) notePressRenderCost(pb.PRESS_RENDER_SLOW_MS + 10)
    expect(pb.slowPressDevice(), 'NON-VACUITY').toBe(true)
    board(3); frame()
    expect(await answered()).toBe('held')
  })
  it('OD7 a browser with long tasks alone', async () => {
    board(3); frame({ kind: 'task', dur: 62, drew: 55 })
    expect(await answered()).toBe('now')
    frame({ kind: 'task', dur: 62, drew: -20 })
    expect(await answered(), 'the charts drew before it').toBe('held')
  })
  it('OD8 every other reader of the clock is unchanged', () => {
    board(3); frame()
    expect(counts().frames, 'NON-VACUITY: it is known as the drawing\'s').toBe(1)
    expect(pb.pageBusyNow()).toBe(true)
    expect(pb.pressPreRenderFits({ charts: 3 }), 'the press\'s own pre-render').toBe(false)
    expect(pb.pressStepFits(), 'a staged step').toBe(false)
    expect(pb.longFrameWithin(250), 'the typed lanes').toBe(true)
  })
  it('OD9 three charts\' answers are three tasks', async () => {
    board(3); frame()
    // (every timer callback is a task of its own; `task` names the one running)
    let task = 0
    const timer = globalThis.setTimeout
    const drawn = []
    globalThis.setTimeout = (fn, ms) => timer(() => { task += 1; fn() }, ms)
    try {
      const feeds = [0, 1, 2].map((i) => forwardWhileCurrent(layer(), () => { drawn.push([i, task]) }, undefined, { smallFromShown: () => false }))
      noteBoardInput()
      for (const f of feeds) f.cb()
      await vi.advanceTimersByTimeAsync(FRAME)
      for (const f of feeds) f.stop()
    } finally { globalThis.setTimeout = timer }
    expect(drawn.map(([i]) => i).sort()).toEqual([0, 1, 2])
    expect(new Set(drawn.map(([, t]) => t)).size, 'two charts drawn in one task').toBe(3)
  })
})
