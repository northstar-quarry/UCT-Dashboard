// app/src/components/chart/engine/runtime/__tests__/matrixOperations.test.js
//
// ⭐ ENGINE 132 — EVERY `matrix.*` OPERATION AGAINST TRADINGVIEW'S OWN NUMBERS, the exact double on every bar, and
// what stops by name because no reading settles it.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { GRID, FOR_IN, reading, titlesOf, readingOf, columns } from './matrixGrids.js'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'
import { ARRAY_FNS } from '../collections.js'
import { MATRIX_WRITES } from '../matrices.js'
import { DEFAULT_LIMITS } from '../limits.js'

beforeAll(openDoor)
afterAll(closeDoor)

const BARS = walk(9, 12)
const run = (...lines) => paste(['//@version=6', 'indicator("m")', ...lines].join('\n'), { bars: BARS })
const last = (...lines) => {
  const r = run(...lines)
  if (!r.ok) throw new Error(r.declined ? r.declined.why : r.reason)
  const errors = Object.values(r.errors)
  if (errors.length) throw new Error(errors[0].message)
  return r.plots.map((p) => p[p.length - 1])
}
/** `matrix.new` filled row by row. */
const make = (name, rows) => [`${name} = matrix.new<float>(${rows.length}, ${rows[0].length}, 0.0)`,
  ...rows.flatMap((row, r) => row.map((v, c) => `${name}.set(${r}, ${c}, ${v})`))]

describe.each([...GRID, FOR_IN].map((cap) => [cap.id, cap]))('%s', (_id, cap) => {
  let ours
  beforeAll(() => { ours = columns(cap) })
  it.each(titlesOf(cap))('%s', (title) => {
    const want = readingOf(cap, title)
    const got = ours.get(title)
    expect(got).toEqual(want)
  })
})

// `hist-check-92` (6, 40 and 100 rows): rows that tie keep their order going up and are in the exact reverse going down
describe('rows that tie in a sort', () => {
  const cap = reading('hist-check-92-rddt-1d-2026-12-23')
  let ours
  beforeAll(() => {
    const at = cap.bars.fields.indexOf('time')
    const bars = cap.bars.rows.map((r) => ({ t: r[at], o: r[at + 1], h: r[at + 2], l: r[at + 3], c: r[at + 4], v: r[at + 5] }))
    ours = paste(cap.source.text, { bars }).plots
  })
  it.each(titlesOf(cap).map((t, k) => [t, k]))('rows that tie, %s', (title, k) => expect(ours[k]).toEqual(readingOf(cap, title)))
})

describe('what follows from the readings', () => {
  it('a larger inverse, determinant and eigenvalues hold their own identities', () => {
    const rows = [[4, 1, 2, 0], [1, 3, 0, 1], [2, 0, 5, 1], [0, 1, 1, 6]]
    const [product, off, dets, sum, trace] = last(...make('m', rows), 'p = m.mult(m.inv())', 'plot(p.get(2, 2))', 'plot(p.get(3, 0))',
      'plot(m.det() * m.inv().det())', 'e = m.eigenvalues()', 'plot(e.sum())', 'plot(m.trace())', 'plot(e.get(0) >= e.get(1) and e.get(2) >= e.get(3) ? 1 : 0)')
    expect(product).toBeCloseTo(1, 12)
    expect(off).toBeCloseTo(0, 12)
    expect(dets).toBeCloseTo(1, 12)
    expect(sum).toBeCloseTo(trace, 10)
  })
  it('swapping two rows turns the sign of the determinant', () => {
    // no matrix in the readings needs a row swap on the way
    const rows = [[1, 2, 0], [3, 4, 1], [5, 0, 2]]
    const [sum, det] = last(...make('m', rows), 'd = m.det()', 'm.swap_rows(0, 2)', 'plot(d + m.det())', 'plot(d)')
    expect(sum).toBeCloseTo(0, 12)
    expect(det).toBeCloseTo(1 * (4 * 2 - 1 * 0) - 2 * (3 * 2 - 1 * 5), 12)
  })
  it('pinv of a tall matrix is a left inverse', () => {
    const [one, zero] = last(...make('m', [[1, 2], [3, 4], [5, 7]]), 'p = m.pinv().mult(m)', 'plot(p.get(1, 1))', 'plot(p.get(0, 1))')
    expect(one).toBeCloseTo(1, 12)
    expect(zero).toBeCloseTo(0, 12)
  })
  it('rank counts the independent rows', () => {
    expect(last(...make('m', [[1, 2, 3], [2, 4, 6], [1, 0, 1]]), 'plot(m.rank())')).toEqual([2])
  })
  it('add_row and add_col after the last row or column is gone', () => {
    expect(last('m = matrix.new<float>(1, 3, 1.0)', 'm.remove_row()', 'm.add_row()', 'plot(m.rows() * 10 + m.columns())')).toEqual([13])
  })
  it('the questions, on a matrix that is each thing', () => {
    expect(last(...make('m', [[0, 2], [-2, 0]]), 'plot(m.is_antisymmetric() and not m.is_symmetric() ? 1 : 0)',
      ...make('n', [[0, 2], [3, 0]]), 'plot(n.is_antidiagonal() and not n.is_diagonal() ? 1 : 0)',
      ...make('t', [[1, 0], [3, 4]]), 'plot(t.is_triangular() and not t.is_binary() ? 1 : 0)',
      'z = matrix.new<float>(2, 3, 0.0)', 'plot(z.is_zero() and not z.is_diagonal() ? 1 : 0)',
      ...make('s', [[0.5, 0.5], [0.5, 0.5]]), 'plot(s.is_stochastic() and not s.is_identity() ? 1 : 0)')).toEqual([1, 1, 1, 1, 1])
  })
  it('text and colour cells keep their kind', () => {
    expect(last('t = matrix.new<string>(1, 1, "ab")', 'plot(str.length(t.get(0, 0) + "c"))', 'c = matrix.new<color>(1, 1, color.red)',
      'x = c.get(0, 0)', 'plot(x == color.red ? 1 : 0)')).toEqual([3, 1])
  })
  it('a cell read in one arm of `?:` runs only when that arm is chosen', () => {
    expect(last('m = matrix.new<float>()', 'n = m.rows()', 'plot(na(n) or n == 0 ? 7 : m.get(0, 0))', 'plot(m.rows() > 0 ? m.get(0, 0) : 8)')).toEqual([7, 8])
  })
})

describe('⛔ the two run-time errors TradingView makes, in a member\'s words', () => {
  it('RE10097: the inverse of a singular matrix', () => {
    expect(() => last('m = matrix.new<float>(2, 2, 1.0)', 'plot(m.inv().get(0, 0))'))
      .toThrow(/this matrix has no inverse, because its determinant is zero\. TradingView stops the script here too/)
  })
  it('RE10084: a row of the wrong size', () => {
    expect(() => last('m = matrix.new<float>(2, 3, 1.0)', 'm.add_row(0, array.from(1.0, 2.0))', 'plot(m.rows())'))
      .toThrow(/the array holds 2 values and the matrix has 3 columns; they must be the same number\. TradingView stops the script here too/)
  })
})

describe('⛔ no reading settles it, so it stops by name', () => {
  const TWO = make('m', [[1, 2], [3, 4]])
  it.each([
    ['det of a matrix that is not square', ['m = matrix.new<float>(2, 3, 1.0)', 'plot(m.det())'], /matrix\.det of a 2×3 matrix, which is not square/],
    ['eigenvalues of a matrix that is not symmetric', [...TWO, 'plot(m.eigenvalues().get(0))'], /not symmetric/],
    ['eigenvectors past 2×2', ['m = matrix.new<float>(3, 3, 1.0)', 'plot(m.eigenvectors().get(0, 0))'], /eigenvectors of a 3×3 matrix/],
    ['pinv with dependent rows', ['m = matrix.new<float>(2, 3, 1.0)', 'plot(m.pinv().get(0, 0))'], /dependent rows or columns/],
    ['inv where rounding decides', [...make('m', [[1, 1], [1, 1.0000000000001]]), 'plot(m.inv().get(0, 0))'], /rounding decides/],
    ['an na cell in a product', [...TWO, 'm.set(0, 0, na)', 'plot(m.mult(2.0).get(1, 1))'], /matrix\.mult over an `na` element/],
    ['a product whose sizes do not fit', [...TWO, 'plot(m.mult(array.from(1.0, 2.0, 3.0)).get(0))'], /a 2×2 matrix and an array of 3/],
    ['a power below 1', [...TWO, 'plot(m.pow(0).get(0, 0))'], /to the power 0/],
    ['concat of different widths', [...TWO, 'm.concat(matrix.new<float>(1, 3, 1.0))', 'plot(m.rows())'], /matrix\.concat of a 2×2 and a 1×3 matrix/],
    ['reshape to another count', [...TWO, 'm.reshape(3, 2)', 'plot(m.rows())'], /reshape of a 2×2 matrix to 3×2/],
    ['antisymmetric with a filled diagonal', [...make('m', [[1, 2], [-2, 1]]), 'plot(m.is_antisymmetric() ? 1 : 0)'], /on its diagonal and beside it/],
    ['stochastic by its rows alone', [...make('m', [[0.5, 0.5], [1, 0]]), 'plot(m.is_stochastic() ? 1 : 0)'], /only the rows or only the columns/],
    ['min of nothing but na', ['m = matrix.new<float>(2, 2)', 'plot(m.min())'], /every cell is `na`/],
  ])('%s', (_name, lines, says) => {
    expect(() => last(...lines)).toThrow(says)
    expect(() => last(...lines)).toThrow(/has not been compared with TradingView/)
  })
})

describe('⛔ a walk whose body may change the matrix is refused by name', () => {
  const M = ['m = matrix.new<float>(2, 2, close)', 'float t = 0']
  it.each([
    ['a row is added', [...M, 'for row in m', '    m.add_row(0)', 'plot(t)'], '`m`, the matrix it walks'],
    ['a cell is set, in the function spelling', [...M, 'for [i, row] in m', '    matrix.set(m, i, 0, 1.0)', 'plot(t)'], '`m`, the matrix it walks'],
    ['through a second name', [...M, 'n = m', 'for row in m', '    n.remove_row(0)', 'plot(t)'], '`n`, which may be `m`'],
    ['in a function', ['g(matrix<float> x) =>', '    x.reshape(1, 4)', '    0', ...M, 'for row in m', '    t += g(m)', 'plot(t)'], 'which may be `m`'],
    ['the name is pointed at another matrix', [...M, 'for row in m', '    m := matrix.new<float>(1, 1, 0.0)', 'plot(t)'], 'which matrix `m` names'],
    ['the row it was handed is written', [...M, 'for row in m', '    row.set(0, 1.0)', 'plot(t)'], 'may write to the row `row`'],
  ])('%s', (_name, lines, says) => {
    const r = run(...lines)
    expect(r.ok).toBe(false)
    expect(r.declined.code).toBe('runtime:loop')
    expect(r.declined.why).toContain(says)
  })
  it('CONTROL: another new matrix may change during the walk', () => {
    expect(last(...M, 'n = matrix.new<float>()', 'for row in m', '    n.add_row(n.rows(), row)', 'plot(n.rows())')).toEqual([2])
  })
})

describe('the budget', () => {
  const spent = (name, args) => {
    let n = 0
    ARRAY_FNS[name].fn(args, { charge: (limit, k) => { if (limit === 'ARRAY_OPERATIONS') n += k }, peak: () => {} }, 'float')
    return n
  }
  const square = (n) => {
    const m = ARRAY_FNS['matrix.new'].fn([n, n, 1], { charge: () => {}, peak: () => {} }, 'float')
    for (let i = 0; i < n; i += 1) m.cells[i][i] = 2
    return m
  }
  it('cell by cell work costs its cells, and the cubic members cost their cube', () => {
    for (const name of ['copy', 'transpose', 'avg', 'reverse', 'is_symmetric']) expect(spent(`matrix.${name}`, [square(10)]), name).toBe(100)
    expect(spent('matrix.mult', [square(10), square(10)])).toBe(1000)
    expect(spent('matrix.det', [square(10)])).toBe(1000)
    expect(spent('matrix.inv', [square(10)])).toBe(2000)
    expect(spent('matrix.pow', [square(10), 4])).toBe(3000)
    expect(spent('matrix.eigenvalues', [square(10)])).toBeGreaterThan(1000)
  })
  it('every member but the constant-time reads charges something', () => {
    const free = Object.keys(MATRIX_WRITES).filter((name) => {
      const args = { 'matrix.new': [2, 2, 1], 'matrix.get': [square(2), 0, 0], 'matrix.set': [square(2), 0, 0, 1], 'matrix.row': [square(2), 0],
        'matrix.col': [square(2), 0], 'matrix.fill': [square(2), 1], 'matrix.swap_rows': [square(2), 0, 1], 'matrix.swap_columns': [square(2), 0, 1],
        'matrix.reshape': [square(2), 1, 4], 'matrix.pow': [square(2), 2] }[name]
        || (ARRAY_FNS[name].args.length === 2 && /sum|diff|mult|kron|concat/.test(name) ? [square(2), square(2)] : [square(2)])
      return spent(name, args) === 0
    })
    expect(free.sort()).toEqual(['matrix.columns', 'matrix.elements_count', 'matrix.get', 'matrix.is_square', 'matrix.rows'])
  })
  it('no matrix passes TradingView\'s 100,000 elements, also one an operation makes', () => {
    expect(DEFAULT_LIMITS.ARRAY_ELEMENTS).toBe(100000)
    expect(() => last('m = matrix.new<float>(400, 400, 1.0)', 'plot(m.rows())')).toThrow(/100,000/)
    expect(() => last('m = matrix.new<float>(20, 20, 1.0)', 'plot(m.kron(m).rows())')).toThrow(/100,000/)
  })
})
