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
