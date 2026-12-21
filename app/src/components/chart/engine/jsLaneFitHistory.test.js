// ⭐⭐ (2026-12-21) a JavaScript indicator whose work grows with the square of the history (a loop over every earlier bar,
// on every bar: Deepvue's P2P Volume and Volume Pro) fits a shorter history instead of being refused (`scriptColumns.js`)
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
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
