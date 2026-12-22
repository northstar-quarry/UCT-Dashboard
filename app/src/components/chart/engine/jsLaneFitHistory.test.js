// ⭐⭐ (2026-12-21) a JavaScript indicator whose work grows with the square of the history (a loop over every earlier bar,
// on every bar: Deepvue's P2P Volume and Volume Pro) fits a shorter history instead of being refused (`scriptColumns.js`)
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane, installScriptSandbox } from './scriptColumns'
import { createJsWorkerClient } from './jsLane/jsWorkerClient.js'
import { answerJob } from './jsLane/jsWorkerCore.js'
import { packBars } from './jsLane/packBars.js'
import { loadSandbox } from './jsLane/jsSandbox.js'
import { scriptWindowNoteOf } from './jsLane/scriptWindow.js'
import './jsLane/install.js'

const BARS = Array.from({ length: 3000 }, (_, i) => ({ t: 1767225600 + i * 300, o: 10, h: 11, l: 9, c: 10 + (i % 7), v: 1000 + (i % 13) }))
const CTX = { tf: '5', sym: 'TEST', symbol: { ticker: 'TEST' }, newestBarIsForming: false, exchangeOf: () => null }
const script = (body) => ({ id: `u_fit${Math.random().toString(36).slice(2, 8)}`, name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_fit', rev: 1, source: `indicator({ pane: 'own', outputs: { r: {} }, compute(bar) { ${body} } })` },
  plots: [{ key: 'r', style: 'line' }], placement: { target: 'own' } })
// every earlier bar, 60 times over, on every bar: on 3,000 bars it meets the work limit or the page's clock, whichever first
const QUADRATIC = 'let s = 0; for (let i = 0; i <= bar.index; i++) for (let r = 0; r < 60; r++) s += r; return { r: s }'

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())
const finite = (col) => Array.from(col).filter((v) => Number.isFinite(v)).length

describe('a script too slow for the whole history fits a shorter one', () => {
  it('is drawn on the newest bars that fit, and says why', { timeout: 60000 }, () => {
    const cols = computeFor(script(QUADRATIC), BARS, {}, CTX)
    expect(columnErrors(cols), JSON.stringify(columnErrors(cols))).toEqual({})
    const n = finite(cols.r)
    expect(n).toBeGreaterThan(500)
    expect(n).toBeLessThan(BARS.length)
    expect(Number.isFinite(cols.r[BARS.length - 1])).toBe(true)          // the newest bar is drawn
    expect(Number.isFinite(cols.r[0])).toBe(false)                       // the oldest is not
    expect(scriptWindowNoteOf(cols).reason).toMatch(/looks back over every earlier bar on each bar/)
  })
  it('CONTROL: a script whose work is linear is drawn on every bar, with no note', () => {
    const cols = computeFor(script('return { r: bar.close }'), BARS, {}, CTX)
    expect(finite(cols.r)).toBe(BARS.length)
    expect(scriptWindowNoteOf(cols)).toBe(null)
  })
  it('CONTROL: a loop that never ends is still refused', () => {
    const cols = computeFor(script('while (true) {} return { r: 1 }'), BARS, {}, CTX)
    expect(columnErrors(cols).r).toMatchObject({ guard: 'script:work-limit' })
  })
})

// ⭐⭐ (2026-12-21) IN THE BACKGROUND WORKER (the member's chart): the clock there is 15 s, so the program is stopped by its WORK,
// the same bar on every computer. The worker is the real run behind a fake thread (`jsLaneWorker.test.js`). Last in this
// file: it installs the worker for the rest of it.
describe('in the background worker, a program stopped by its work fits a shorter history', () => {
  let Q
  const posted = []
  const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve() }
  const thread = () => {
    const w = { terminated: false, terminate() { w.terminated = true },
      postMessage(m) { posted.push(m.bars.length / 6); queueMicrotask(() => { if (!w.terminated) w.onmessage?.({ data: answerJob(Q, structuredClone(m)) }) }) } }
    return w
  }
  beforeAll(async () => { Q = await loadSandbox() })
  beforeEach(() => { posted.length = 0; installScriptSandbox({ client: createJsWorkerClient({ factory: thread }), pack: packBars, load: async () => { throw new Error('page') } }) })
  // every earlier bar, 880 times over: on 1,200 bars its work stops it at bar 531 (measured). Under 5,000 bars a run's work
  // allowance is its floor (25,000 ticks), the same on 531 bars as on 1,200: 531 bars fit, and 85% of them, 451, are run.
  const HEAVY = 'let s = 0; for (let i = 0; i <= bar.index; i++) for (let r = 0; r < 880; r++) s += r; return { r: s }'
  const B1200 = BARS.slice(-1200)
  async function drawn(doc) {
    computeFor(doc, B1200, {}, CTX)
    for (let k = 0; k < 4; k++) { await settle(); computeFor(doc, B1200, {}, CTX) }
    await settle()
    return computeFor(doc, B1200, {}, CTX)
  }

  it('⭐⭐ a fit of 400 to 500 bars is drawn (Deepvue draws on ~420), from the work allowance as it really is', { timeout: 120000 }, async () => {
    const doc = script(HEAVY)
    const cols = await drawn(doc)
    expect(columnErrors(cols), JSON.stringify(columnErrors(cols))).toEqual({})
    const n = finite(cols.r)
    expect(n).toBeGreaterThanOrEqual(400)
    expect(n).toBeLessThan(500)
    expect(Number.isFinite(cols.r[B1200.length - 1])).toBe(true)
    expect(posted).toEqual([1200, n])                                    // the stopped run, then the fitted one
  })

  it('⭐ the fit outlives the page\'s memory (a reload): the next run is the fitted one, never the whole history first', { timeout: 120000 }, async () => {
    const doc = script(HEAVY)
    await drawn(doc)
    const fit = posted[1]
    resetScriptColumns()                                                // what a reload forgets
    posted.length = 0
    const cols = await drawn(doc)
    expect(posted).toEqual([fit])
    expect(finite(cols.r)).toBe(fit)
    expect(Object.keys(sessionStorage).some((k) => k.startsWith('uct.jsLane.fit|') && k.includes(doc.id))).toBe(true)
  })

  it('CONTROL: a linear script is one run on every bar, with no note', { timeout: 60000 }, async () => {
    const cols = await drawn(script('return { r: bar.close }'))
    expect(posted).toEqual([1200])
    expect(finite(cols.r)).toBe(1200)
    expect(scriptWindowNoteOf(cols)).toBe(null)
  })
})
