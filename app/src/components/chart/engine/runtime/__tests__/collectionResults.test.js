// app/src/components/chart/engine/runtime/__tests__/collectionResults.test.js
//
// ⭐ ENGINE 132 — WHAT A MEMBER HANDS BACK IS KNOWN IN BOTH SPELLINGS: `matrix.det(m)` and `m.det()`, chained, and
// through a user function. The captured scripts are respelled and must still give TradingView's numbers.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { GRID, titlesOf, readingOf, columns } from './matrixGrids.js'
import { openDoor, closeDoor } from './memberDoorRun.js'
import { ARRAY_FNS } from '../collections.js'
import { COLLECTION_RESULT } from '../collectionResults.js'

beforeAll(openDoor)
afterAll(closeDoor)

const same = (cap, source) => {
  const ours = columns(cap, source)
  for (const title of titlesOf(cap)) if (!title.startsWith('A27')) expect(ours.get(title), title).toEqual(readingOf(cap, title))
}
/** `name.member(…)` on one of `names` -> `matrix.member(name, …)`. */
const toFunctionForm = (source, names) => source
  .replace('b3.inv().get(2, 1)', 'matrix.get(matrix.inv(b3), 2, 1)')
  .replace(new RegExp(`(?<![\\w.])(${names})\\.(\\w+)\\(\\)`, 'g'), 'matrix.$2($1)')
  .replace(new RegExp(`(?<![\\w.])(${names})\\.(\\w+)\\(`, 'g'), 'matrix.$2($1, ')
/** `matrix.member(name, …)` -> `name.member(…)`. */
const toMethodForm = (source) => source
  .replace('matrix.get(matrix.sum(si, 0.5), 0, 0)', 'si.sum(0.5).get(0, 0)')
  .replace(/matrix\.(?!new)(\w+)\((\w+)\)/g, '$2.$1()')
  .replace(/matrix\.(?!new)(\w+)\((\w+), /g, '$2.$1(')

describe('one operation, two spellings, TradingView\'s numbers', () => {
  it('grid-check-1 in the function form', () => {
    const source = toFunctionForm(GRID[0].source.text, 'm|s|s2|c|sub|g|held|n|b|w')
    expect(source).toContain('c = matrix.copy(m)')
    same(GRID[0], source)
  })
  it('grid-check-2 in the function form', () => {
    const source = toFunctionForm(GRID[1].source.text, 'm|r|p|q|t|i2|pv|d|d2|pw|x|y|z|o|j|e|ec|k|f|b3')
    expect(source).toContain('matrix.det(m)')
    expect(source).not.toMatch(/\bm\.\w+\(/)
    same(GRID[1], source)
  })
  it('grid-check-3 in the method form', () => {
    const source = toMethodForm(GRID[2].source.text)
    expect(source).not.toMatch(/matrix\.(?!new)/)
    same(GRID[2], source)
  })
})

describe('a chained call, a function\'s result, a function\'s argument', () => {
  const [cap, two] = GRID
  const M = cap.source.text.split('\n').slice(3, 7)
  const N = two.source.text.split('\n').slice(3, 12)
  const plot = (from, lines) => [...columns(from, ['//@version=6', 'indicator("x")', ...lines].join('\n')).values()]
  it('chained, both spellings mixed', () => {
    const got = plot(cap, [...M, 'plot(m.copy().get(1, 2), "a")', 'plot(matrix.copy(m).row(2).sum(), "b")', 'plot(m.submatrix(0, 3).max(), "c")'])
    expect(got).toEqual([readingOf(cap, 'A04'), readingOf(cap, 'A05'), readingOf(cap, 'A08')])
  })
  it('what a user function hands back', () => {
    const got = plot(two, [...N, 'flip(matrix<float> x) => x.transpose()', 't = flip(r)', 'plot(t.get(2, 1), "a")', 'plot(flip(r).get(2, 1), "b")',
      'times(matrix<float> x, float by) =>', '    y = x.mult(by)', '    y', 'plot(times(m, 3.0).get(1, 1), "c")'])
    expect(got).toEqual([readingOf(two, 'B08'), readingOf(two, 'B08'), readingOf(two, 'B04')])
  })
  it('a parameter written without a type takes the matrix it is handed, and an array where it is handed one', () => {
    const got = plot(two, ['area(x) => x.det()', 'first(x) => x.get(0, 0)', 'many(x) => x.size()', ...N, 'plot(area(m), "a")', 'plot(first(m.pow(2)), "b")',
      'plot(many(m.mult(array.from(1.0, 2.0))), "c")'])
    expect(got).toEqual([readingOf(two, 'B09'), readingOf(two, 'B18'), readingOf(two, 'B06')])
  })
  it('a matrix held in a user type\'s field', () => {
    expect(plot(two, ['type Box', '    matrix<float> cells', ...N, 'b = Box.new(m)', 'plot(b.cells.det(), "a")', 'plot(b.cells.inv().get(0, 0), "b")']))
      .toEqual([readingOf(two, 'B09'), readingOf(two, 'B12')])
  })
})

describe('the list', () => {
  const members = Object.keys(ARRAY_FNS).filter((n) => /^(array|matrix|map)\.|^str\.split$/.test(n))
  it('every member has a result, and nothing else is listed', () => {
    expect(Object.keys(COLLECTION_RESULT).sort()).toEqual(members.sort())
  })
  it('it agrees with what the run hands back', () => {
    const KINDS = { array: ['made', 'self', 'numbers', 'elements', 'keys'], matrix: ['made', 'self', 'matrix', 'product'], map: ['made', 'self'],
      number: ['number', 'bool'], string: ['text'], any: ['element'], void: ['nothing'] }
    for (const name of members) expect(KINDS[ARRAY_FNS[name].returns], name).toContain(COLLECTION_RESULT[name])
  })
})
