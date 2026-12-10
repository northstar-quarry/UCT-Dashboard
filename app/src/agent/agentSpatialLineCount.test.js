// A whole LINE said by its side and count ("the bottom two", "the left two charts") or side and plural noun ("the bottom
// charts"), and a DEGREE word before a keep-tail ("exactly as they are"): spatialCheck.lineCountForm, read at the entry of
// spatialConstraints and excludedCharts (Baseline 1 own-bottom-two-hourly; C:/w/pl-notes/CHART-EXEC-FAILURES-1207.md).
// Only when the line on that side holds EXACTLY that many charts; anything else stays unread and is asked about, as before.
import { describe, it, expect, beforeAll } from 'vitest'
import { registerBuiltins } from './builtins'
import { getCapability, getTargetKind } from './capabilities'
import { spatialConstraints, excludedCharts, checkSpatialConstraints, lineCountForm, UNPLACED } from './spatialCheck'
import { makeBoard } from './__fixtures__/board'

beforeAll(() => { registerBuiltins() })
const cell = (id, x, y, w = 12, h = 10) => ({ id, type: 'chart', x, y, w, h, color: 'N' })
// 2×2: SPY QQQ / NVDA TSLA
const FOUR = () => makeBoard(['c1', 'c2', 'c3', 'c4'].map((id, i) => cell(id, (i % 2) * 12, Math.floor(i / 2) * 10)), { 'N:c1': 'SPY', 'N:c2': 'QQQ', 'N:c3': 'NVDA', 'N:c4': 'TSLA' })
// two on top, THREE on the bottom
const TWO_THREE = () => makeBoard([cell('t1', 0, 0), cell('t2', 12, 0), cell('b1', 0, 10, 8), cell('b2', 8, 10, 8), cell('b3', 16, 10, 8)],
  { 'N:t1': 'SPY', 'N:t2': 'QQQ', 'N:b1': 'NVDA', 'N:b2': 'TSLA', 'N:b3': 'AMD' })
const live = (b) => b.host.charts.list()
const k = (t, b) => { const r = spatialConstraints(t, live(b), null, {}); return { allowed: r.allowed ? [...r.allowed].sort() : null, excluded: [...r.excluded].sort() } }
const tf = (refs) => refs.map(r => ({ action: 'chart.setTimeframe', target: r, args: { timeframe: '60' } }))
const check = (b, t, refs) => checkSpatialConstraints({ host: b.host, ops: tf(refs), text: t, getTargetKind, getCapability })

describe('a line by side + count / plural noun is that line', () => {
  it.each([
    ['change the bottom two charts to hourly', ['c3', 'c4']],
    ['make the bottom two hourly', ['c3', 'c4']],
    ['make the top two weekly', ['c1', 'c2']],
    ['make the bottom charts hourly', ['c3', 'c4']],
    ['make the left two charts weekly', ['c1', 'c3']],
    ['make the right two weekly', ['c2', 'c4']],
  ])('"%s" → %j', (t, want) => expect(k(t, FOUR()).allowed).toEqual(want))
  it('the owner\'s sentence: the bottom row allowed, the top row excluded, nothing unplaced; the right plan passes', () => {
    const t = 'Change the bottom two charts to hourly timeframes and leave the top two exactly as they are.'
    expect(k(t, FOUR())).toEqual({ allowed: ['c3', 'c4'], excluded: ['c1', 'c2'] })
    expect(check(FOUR(), t, ['c3', 'c4'])).toBeNull()
  })
})

describe('never over-reads: anything else stays unread (and is asked), as before', () => {
  it('a count that is NOT the line\'s size ("the bottom two" with three on the bottom) is not the line', () => {
    expect(lineCountForm('make the bottom two hourly', live(TWO_THREE()))).toBe('make the bottom two hourly')
    expect(k('make the bottom two hourly', TWO_THREE()).allowed).toBeNull()
    expect(k('make the top two hourly', TWO_THREE()).allowed).toEqual(['t1', 't2'])       // two on top: it is
  })
  it('a plan on the WRONG line is still asked (the rail protects the words)', () => {
    expect(check(FOUR(), 'make the bottom two charts hourly', ['c1', 'c2'])?.ask).toBeTruthy()
    expect(check(FOUR(), 'make the bottom two hourly and leave the top two exactly as they are', ['c1', 'c3'])?.ask).toBeTruthy()
  })
  it('a count without a line ("two charts"), a count on something else ("the bottom two drawings"), a single chart, line nouns: unchanged', () => {
    for (const t of ['make two charts hourly', 'delete the bottom two drawings', 'make the top one weekly', 'make the bottom two rows hourly'])
      expect(lineCountForm(t, live(FOUR()))).toBe(t)
  })
  it('the degree word goes only before a keep-tail ("exactly 50", "just the RSI" are untouched)', () => {
    for (const t of ['set it to exactly 50', 'add just the RSI', 'leave it exactly where I put the line'])
      expect(lineCountForm(t, live(FOUR()))).toBe(t)
    expect(lineCountForm('leave the top row exactly as they are', live(FOUR()))).toBe('leave the top row as they are')
  })
  it('an exclusion the board cannot place is still UNPLACED ("leave the middle two alone" on a 2×2)', () => {
    expect([...excludedCharts('make them weekly and leave the middle two alone', live(FOUR()), null)]).toContain(UNPLACED)
  })
})

// ── review of 16d4f7e7 ──
// 2×3: a1 a2 a3 / b1 b2 b3
const TWO_BY_THREE = () => makeBoard(['a1', 'a2', 'a3', 'b1', 'b2', 'b3'].map((id, i) => cell(id, (i % 3) * 8, Math.floor(i / 3) * 10, 8)),
  { 'N:a1': 'SPY', 'N:a2': 'QQQ', 'N:a3': 'IWM', 'N:b1': 'NVDA', 'N:b2': 'TSLA', 'N:b3': 'AMD' })

describe('R1: only a GEOMETRIC side takes the count form; an ORDER word stays unread (as on master)', () => {
  it.each(['make the first two charts hourly', 'make the last two charts hourly', 'make the middle two hourly', 'make the second two charts hourly', 'make the first two hourly'])(
    '2×3 "%s": unchanged, no target stated', (t) => {
      expect(lineCountForm(t, live(TWO_BY_THREE()))).toBe(t)
      expect(k(t, TWO_BY_THREE()).allowed).toBeNull()
    })
  it('2×3 "make the first two charts hourly": the natural plan (a1, a2) is never asked by this reading', () => {
    expect(check(TWO_BY_THREE(), 'make the first two charts hourly', ['a1', 'a2'])).toBeNull()
  })
  it('2×3 geometric sides still read: "the top three" is the top row; "the left two" is the left column', () => {
    expect(k('make the top three charts hourly', TWO_BY_THREE()).allowed).toEqual(['a1', 'a2', 'a3'])
    expect(k('make the left two charts hourly', TWO_BY_THREE()).allowed).toEqual(['a1', 'b1'])
  })
})

describe('R2: a timeframe word before a keep-tail is never dropped', () => {
  it.each(['keep the top row quarterly as it is', 'keep SPY yearly unchanged', 'leave the top row daily as it is', 'keep the bottom row weekly the same'])(
    '"%s" stays as written', (t) => expect(lineCountForm(t, live(FOUR()))).toBe(t))
})

describe('N1: a hedge before a keep-tail is no certainty: unchanged, and the exclusion stays unplaced (asked)', () => {
  it.each(['partly', 'nearly', 'largely', 'mostly', 'roughly'])('"leave the top row %s as it is"', (h) => {
    const t = `make the bottom row hourly and leave the top row ${h} as it is`
    expect(lineCountForm(t, live(FOUR()))).toBe(t)
    expect([...excludedCharts(t, live(FOUR()), null)]).toContain(UNPLACED)
  })
  it('the rail\'s own intensifiers are the tail: "exactly" / "just" before "as it is" place the exclusion', () => {
    for (const w of ['exactly', 'just']) {
      const t = `make the bottom row hourly and leave the top row ${w} as it is`
      expect([...excludedCharts(t, live(FOUR()), null)].sort()).toEqual(['c1', 'c2'])
    }
  })
})

// ── review of 358b6527: "right" is an intensifier AND a side — a side / position word before a keep-tail is never dropped ──
// 2×2 FOUR: c1 c2 / c3 c4 (top-left, top-right / bottom-left, bottom-right). Each reads as on master.
const ex = (t) => [...excludedCharts(t, live(FOUR()), null)].sort()
describe('a side word before a keep-tail is a PLACE, never an intensifier to drop (master\'s readings)', () => {
  it('1: "make the left charts daily and leave the right alone": the right column excluded; an all-four plan is asked', () => {
    const t = 'make the left charts daily and leave the right alone'
    expect(ex(t)).toEqual(['c2', 'c4'])
    expect(check(FOUR(), t, ['c1', 'c2', 'c3', 'c4'])?.ask).toBeTruthy()
  })
  it('2: "make everything daily but leave the top right as it is": c2 only', () => {
    expect(ex('make everything daily but leave the top right as it is')).toEqual(['c2'])
  })
  it('3: "make all charts daily, keep the bottom right unchanged": c4 only', () => {
    expect(ex('make all charts daily, keep the bottom right unchanged')).toEqual(['c4'])
  })
  it('4: "make all daily and leave the one on the right alone": the right column', () => {
    expect(ex('make all daily and leave the one on the right alone')).toEqual(['c2', 'c4'])
  })
  it('5: "…leave the top right exactly as it is": c2, and the two readers agree', () => {
    const t = 'make everything daily but leave the top right exactly as it is'
    expect(ex(t)).toEqual(['c2'])
    expect([...spatialConstraints(t, live(FOUR()), null, {}).excluded].sort()).toEqual(['c2'])
  })
  it('of the rail\'s intensifiers only the side word stays: "right as it is" is kept, the others are dropped', () => {
    expect(lineCountForm('leave the top right as it is', live(FOUR()))).toBe('leave the top right as it is')
    for (const w of ['just', 'directly', 'immediately', 'exactly'])
      expect(lineCountForm(`leave the top row ${w} as it is`, live(FOUR()))).toBe('leave the top row as it is')
  })
})

// ── review of 496149cb: a bare count at the very END of the words (nothing after it) is the line ──
describe('a bare count that ends the words', () => {
  it.each([['no trailing text', 'leave the top two'], ['trailing spaces', 'leave the top two   '], ['a trailing newline', 'leave the top two\n']])(
    '%s: "the top two" is the top row (two on top)', (_l, t) => {
      expect(lineCountForm(t, live(TWO_THREE())).trimEnd()).toBe('leave the top row')
      expect(lineCountForm(t, live(TWO_THREE())).startsWith('leave the top row')).toBe(true)
    })
})
it('a bare count at the very end, exactly: "leave the top two" → "leave the top row"', () => {
  expect(lineCountForm('leave the top two', live(TWO_THREE()))).toBe('leave the top row')
})
