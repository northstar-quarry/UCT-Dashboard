// ⭐⭐ (2026-12-12, canary session_seasonal-020) `cummaxSince(x, cond)` / `cumminSince(x, cond)`: the highest / lowest
// since the last bar a condition was true, with no window, so a yearly reset reaches back the whole year and one may
// stand inside another (a year's worst drawdown). Values written out by hand; the Python twin is railed by
// `tests/test_running_extremes_since.py` and the cross-lane corpus.
import { describe, expect, it } from 'vitest'
import { cumExtremeSinceCol, interpret, maxLookback } from '../ast/interpret.js'
import { parseFormula } from '../ast/parse.js'

const N = 900          // three years of weekdays, and far past the 300 bars an `accum` is usually given
const BARS = Array.from({ length: N }, (_, i) => {
  const t = new Date(Date.UTC(2022, 10, 1) + i * 86400000).toISOString().slice(0, 10)
  const c = 100 + 20 * Math.sin(i / 37) + i * 0.02
  return { t, o: c - 0.3, h: c + 1 + (i % 4) * 0.25, l: c - 1 - (i % 3) * 0.2, c, v: 1000 + (i * 7919) % 613 }
})
const YEAR = BARS.map((b) => b.t.slice(0, 4))
const RESET = YEAR.map((y, i) => i > 0 && y !== YEAR[i - 1])
const S = (name) => ({ type: 'series', name })
const op = (name, ...args) => ({ type: 'op', name, args })
const call = (name, ...args) => ({ type: 'call', name, args })
const num = (value) => ({ type: 'num', value })
const NEW_YEAR = op('!=', S('year'), { type: 'offset', value: 1, args: [S('year')] })
const DRAWDOWN = call('cumminSince', op('-', op('/', S('close'), call('cummaxSince', S('close'), NEW_YEAR)), num(1)), NEW_YEAR)
// (`year` is a calendar read: it needs the bars' timeframe)
const run = (tree, bars = BARS) => Array.from(interpret(tree, bars, {}, undefined, undefined, { tf: 'D' }))
const byHand = (xs, resets, pick) => {
  let on = false
  let best = NaN
  return xs.map((v, i) => {
    if (resets[i]) { on = true; best = NaN }
    if (!on || !Number.isFinite(v)) return NaN
    best = Number.isNaN(best) ? v : pick(best, v)
    return best
  })
}
const same = (a, b) => (Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) < 1e-12
const eq = (got, want) => { const i = got.findIndex((v, k) => !same(v, want[k])); expect(i, `bar ${i}: ${got[i]} vs ${want[i]}`).toBe(-1) }

describe('running extremes since an event', () => {
  it('the year\'s high and low so far, by hand, on every bar of three years', () => {
    eq(run(call('cummaxSince', S('high'), NEW_YEAR)), byHand(BARS.map((b) => b.h), RESET, Math.max))
    eq(run(call('cumminSince', S('low'), NEW_YEAR)), byHand(BARS.map((b) => b.l), RESET, Math.min))
  })
  it('the event\'s own bar counts, and the extreme starts fresh on it', () => {
    const got = run(call('cummaxSince', S('high'), NEW_YEAR))
    const first = RESET.indexOf(true)
    const second = RESET.indexOf(true, first + 1)
    expect(got.slice(0, first).every(Number.isNaN)).toBe(true)
    expect(got[first]).toBe(BARS[first].h)
    expect(got[second]).toBe(BARS[second].h)
    expect(got[second - 1]).not.toBe(got[second])
  })
  it('one stands inside another: the year\'s worst drawdown, past 300 bars from its anchor', () => {
    const peak = byHand(BARS.map((b) => b.c), RESET, Math.max)
    eq(run(DRAWDOWN), byHand(BARS.map((b, i) => b.c / peak[i] - 1), RESET, Math.min))
    const first = RESET.indexOf(true)
    expect(run(DRAWDOWN)[first + 340]).toBeLessThan(0)
  })
  it('a hole draws nothing and the extreme is held; an event on a hole still starts fresh', () => {
    const first = RESET.indexOf(true)
    const holed = BARS.map((b, i) => (i === first || i === first + 9 ? { ...b, h: NaN } : b))
    const got = run(call('cummaxSince', S('high'), NEW_YEAR), holed)
    expect(got[first]).toBeNaN()
    expect(got[first + 1]).toBe(BARS[first + 1].h)
    expect(got[first + 9]).toBeNaN()
    eq(got, byHand(holed.map((b) => b.h), RESET, Math.max))
  })
  it('the kernel itself gives nothing before the first event (the witness mask over it would hide one that did)', () => {
    expect(Array.from(cumExtremeSinceCol([5, 3, 4], [0, 1, 0], true))).toEqual([NaN, 3, 4])
  })
  it('an unknown condition on a lower value is no restart', () => {
    expect(Array.from(cumExtremeSinceCol([3, 2, 1], [1, NaN, 0], true))).toEqual([3, 3, 3])
  })
  it('no look-ahead: bar i from the bars up to i is the whole run\'s bar i', () => {
    const whole = run(DRAWDOWN)
    for (const i of [60, 61, 62, 200, 425, 426, 427, 899]) expect(same(run(DRAWDOWN, BARS.slice(0, i + 1))[i], whole[i]), `bar ${i}`).toBe(true)
  })
  it('off the listing, a gap before a first event ends only where it is known to: never served early, never blank for good', () => {
    const inner = call('cummaxSince', S('close'), NEW_YEAR)
    const first = RESET.indexOf(true)
    const second = RESET.indexOf(true, first + 1)
    const firstFinite = (tree) => run(tree).findIndex(Number.isFinite)
    expect(firstFinite(call('cumSince', inner, NEW_YEAR))).toBe(first)
    // the outer event falls where the inner read is still unknown (five bars before it are read): the NEXT one clears it
    expect(firstFinite(call('cumminSince', { type: 'offset', value: 5, args: [inner] }, NEW_YEAR))).toBe(second)
    // ⛔ a running total that never starts fresh, or an event that stands on the unknown value, keeps the whole gap
    expect(firstFinite(call('cum', inner))).toBe(-1)
    expect(firstFinite(call('cumSince', S('close'), op('>=', S('close'), inner)))).toBe(-1)
  })
  it('reads no window, and the formula door parses it', () => {
    expect(maxLookback(call('cummaxSince', S('high'), NEW_YEAR))).toBe(1)     // the condition's own year[1]
    const p = parseFormula('cumminSince(close / cummaxSince(close, year != year[1]) - 1, year != year[1])')
    eq(run(p.ast || p.tree || p), run(DRAWDOWN))
  })
})

// ⭐⭐ (2026-12-19, dev ask M009) a windowed line BESIDE the anchored value never read it
describe('an anchored value beside a windowed one (`cummaxSince(...) - 3 * sma(close, 14)`)', () => {
  const HIGH = call('cummaxSince', S('close'), NEW_YEAR)
  const SMA = call('sma', S('close'), num(14))
  const first = RESET.indexOf(true)
  it('THE FINDING: it is drawn from the anchor\'s own first bar, with the value worked by hand', () => {
    const got = run(op('-', HIGH, op('*', num(3), SMA)))
    const high = byHand(BARS.map((b) => b.c), RESET, Math.max)
    const sma = BARS.map((_, i) => (i < 13 ? NaN : BARS.slice(i - 13, i + 1).reduce((a, b) => a + b.c, 0) / 14))
    expect(first).toBeGreaterThan(14)
    expect(Number.isFinite(got[first])).toBe(true)          // (before: withheld for the 14 bars after the anchor)
    eq(got, high.map((h, i) => h - 3 * sma[i]))
  })
  it('CONTROL: a window OVER the anchored value still waits for its own bars after the anchor', () => {
    const got = run(op('-', call('sma', HIGH, num(5)), SMA))
    for (let i = 0; i < first + 4; i++) expect(Number.isNaN(got[i]), `bar ${i}`).toBe(true)
    expect(Number.isFinite(got[first + 30])).toBe(true)
  })
})
