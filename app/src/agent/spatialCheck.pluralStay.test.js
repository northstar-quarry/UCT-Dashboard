// PLURAL-POSITION STAY (live wrong-chart, 12-05): "the top ones stay as they are", "the upper two can stay", "the left pair stays
// put" set a LINE of charts aside. On master a counted / pair referent with no noun excluded nothing (REF_SHAPE has no shape for
// it, and a stay clause has no loose fallback), and a plural position on a grid 4 or more wide excluded only the line's corners
// (it was placed by each chart's `position`, which the inner cells of a 4-wide line do not have). The line is the board's own
// line (as "the top row" is); a count that is not the line's length is UNPLACED (asked), never a guess.
// Expected values are computed here from the grid's shape alone. Made-up tickers only.
import { describe, it, expect } from 'vitest'
import { excludedCharts, UNPLACED } from './spatialCheck'
import { gridPositionWord } from './host'

const grid = (rows, cols) => Array.from({ length: rows * cols }, (_, i) => ({
  ref: `cell:${i}`, label: `ZQ${String.fromCharCode(65 + i)} chart`, symbol: `ZQ${String.fromCharCode(65 + i)}`, tf: 'D',
  position: gridPositionWord(i, rows, cols) || null, cell: { x: (i % cols) * 4, y: Math.floor(i / cols) * 4, w: 4, h: 4 },
}))
const SHAPES = [[2, 2], [2, 3], [3, 3], [2, 4]]
// the line a phrase names, from the shape: a row (first / last) or a column (first / last)
const lineOf = (rows, cols, axis, which) => {
  if (axis === 'row') { const r = which === 'first' ? 0 : rows - 1; return Array.from({ length: cols }, (_, c) => r * cols + c) }
  const c = which === 'first' ? 0 : cols - 1
  return Array.from({ length: rows }, (_, r) => r * cols + c)
}
// [the stay clause, axis, which line, the count it states (null: none)]
const ROWS = [
  ['the top ones stay as they are', 'row', 'first', null],
  ['the upper two can stay', 'row', 'first', 2],
  ['leave the bottom ones be', 'row', 'last', null],
  ['the left pair stays put', 'column', 'first', 2],
  ['the top two stay as they are', 'row', 'first', 2],
  ['the bottom charts stay the same', 'row', 'last', null],
  ['the right ones are fine', 'column', 'last', null],
  ['the lower ones remain unchanged', 'row', 'last', null],
  ['the upper ones can stay as is', 'row', 'first', null],
  ['the left two stay untouched', 'column', 'first', 2],
  ['leave the top ones alone', 'row', 'first', null],
  ['keep the bottom two as they are', 'row', 'last', 2],
  ['the right-hand pair should stay put', 'column', 'last', 2],
  ['the top pair stays as it is', 'row', 'first', 2],
  ['the top row stays as it is', 'row', 'first', null],
]
const CASES = SHAPES.flatMap(([rows, cols]) => ROWS.map(([t, axis, which, n]) => {
  const line = lineOf(rows, cols, axis, which)
  const want = n == null || n === line.length ? line.map(i => `cell:${i}`).sort() : ['UNPLACED']
  return [`${rows}x${cols}`, t, want, grid(rows, cols)]
}))

describe('a plural position or a counted line that stays is that whole line, or asked (count mismatch)', () => {
  it.each(CASES)('%s: "add RSI to every chart, %s" excludes %j', (_b, t, want, board) => {
    const got = [...(excludedCharts(`add RSI to every chart, ${t}`, board) || [])].map(r => (r === UNPLACED ? 'UNPLACED' : r)).sort()
    expect(got).toEqual(want)
  })
})

// ── #4024 review (AUDIT-2 survivors D3, D5): unit pins on the readers each guard governs ─────────────────────────────────
import { negChartRefs } from './spatialCheck'
describe('D3: a counted line is a STAY subject only — in a non-stay negated clause it is no negated-chart piece (as on master)', () => {
  it.each([
    'make every chart hourly but not the upper two', 'make every chart hourly and leave the top two alone', "make every chart hourly, but don't touch the bottom two",
    'make every chart hourly except the left two', 'make every chart hourly, keep the top two as they are',
  ])('"%s" → negChartRefs reads no counted-line piece', (t) => {
    expect(negChartRefs(t, grid(2, 2)).map(r => r.phrase)).toEqual([])
  })
  it('control: the stay form "the upper two can stay" IS read (the line)', () => {
    expect(negChartRefs('make every chart hourly, the upper two can stay', grid(2, 2)).map(r => r.phrase)).toEqual(['the upper two'])
  })
})
describe('D5: "lefthand / righthand" with no separator is the left / right column (the -hand strip; ordinalDigits strips only "-hand" / " hand")', () => {
  it.each([[2, 2], [2, 3]])('%ix%i: "the righthand two can stay" and "the lefthand pair stays put" exclude exactly that column', (rows, cols) => {
    const ex = (t) => [...excludedCharts(`make every chart hourly, ${t}`, grid(rows, cols))].map(r => (r === UNPLACED ? 'UNPLACED' : r)).sort()
    expect(ex('the righthand two can stay')).toEqual(lineOf(rows, cols, 'column', 'last').map(i => `cell:${i}`).sort())
    expect(ex('the lefthand pair stays put')).toEqual(lineOf(rows, cols, 'column', 'first').map(i => `cell:${i}`).sort())
    expect(ex('the right ones can stay')).toEqual(ex('the righthand two can stay'))                  // control: the plain word, same line
  })
})

// ── stacked on #4024: "the righthand ones can stay" excluded the right column AND added UNPLACED (a needless ask). ROOT CAUSE: the
// exclusion-object STAY reader took "the righthand ones" for a DESCRIBED set ("the red ones" shape) — its own rule leaves a
// POSITION's stated keep to the line reader, but the position test (xoPositionShaped) did not know the counted / plural line
// shape PLURAL_LINE that the line reader places. Now a PLURAL_LINE is position-shaped, and the stay reader's description test
// skips position-shaped subjects (as its rule says) — the line reader alone places it.
describe('a plural line that stays is placed by the line reader alone — never also UNPLACED', () => {
  const ex = (t, rows, cols) => [...excludedCharts(`make every chart hourly, ${t}`, grid(rows, cols))].map(r => (r === UNPLACED ? 'UNPLACED' : r)).sort()
  it.each([[2, 2], [2, 3]])('%ix%i: righthand / right-hand / right ones, lefthand charts → exactly that column, no UNPLACED', (rows, cols) => {
    const right = lineOf(rows, cols, 'column', 'last').map(i => `cell:${i}`).sort()
    const left = lineOf(rows, cols, 'column', 'first').map(i => `cell:${i}`).sort()
    for (const t of ['the righthand ones can stay', 'the right-hand ones can stay', 'the right ones can stay', 'the righthand charts stay as they are']) expect(ex(t, rows, cols), t).toEqual(right)
    expect(ex('the lefthand charts stay put', rows, cols)).toEqual(left)
  })
  it('controls: D4 (a count that does not fit) is still UNPLACED; a described set the board does not carry is still UNPLACED; a ticker description is still placed', () => {
    expect(ex('the upper three can stay', 2, 2)).toEqual(['UNPLACED'])
    expect(ex('the red ones stay as they are', 2, 2)).toEqual(['UNPLACED'])
    expect(ex('the ZQA ones can stay', 2, 2)).toEqual(['cell:0'])
  })
})
