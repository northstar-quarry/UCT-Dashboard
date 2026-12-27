// app/src/components/chart/engine/runtime/matrices.js
//
// ─── W6-T7 — `matrix.*`, A SIBLING OF `collections.js` ──────────────────────
//
// ⛔⛔ ONE DISPATCH TABLE. These members are not a second table: `collections.js`
// spreads `buildMatrixFns(…)` into `ARRAY_FNS`, so the VM reaches a matrix member
// through the same `OP.ARRAY` op, the same operand-kind check and the same front-end
// admitter (`admitArrayCall`) as an `array.*` member. This module imports nothing
// from `collections.js` (it is handed `CollectionError` and `isUnfilled`), so the two
// cannot form an import cycle.
//
// ⛔⛔ A MATRIX IS A REFERENCE, like an array: `m2 = m` names the same matrix, and
// only `matrix.copy` (or `submatrix`) makes a second one. `matrix.row` / `matrix.col`
// hand back NEW arrays (the reference: "creates a one-dimensional array from the
// elements"), so a write to one never reaches the matrix.
//
// ⭐ SERVED ONLY WHERE A TRADINGVIEW READING OR THE PINE v6 REFERENCE STATES THE RULE. The readings
// (engine 132, NYSE:RDDT 1D, 692 bars each, pinned by `runtime/__tests__/matrixOperations.test.js`):
//   `grid-1-rddt-1d-2026-12-22`  the first 19 members in ordinary use
//   `grid-2-…`                   the rest: mult … kron, the `is_` family, `for row in m`
//   `grid-3-…`                   `na` cells, empty matrices, left-out arguments, defaults
// Two run-time errors were read the same day: `add_row` with an array of the wrong size (RE10084) and
// `inv` of a singular matrix (RE10097). Both stop the run here too, in a member's words.
//
// ⛔ STILL STOPPED BY NAME (`W6-M1`), because no reading settles it:
//   · an `na`, negative or fractional count; an index or range outside the matrix; an empty range; a
//     zero-length `row` / `col` read, and a zero-length array added; `add_col` with the wrong size;
//   · the default cell of the script's own type (a colour's is `na`, and so is a drawing's in a script that draws; one that
//     makes no drawing at all stops), and the default row or column of
//     a matrix that is not numeric;
//   · `min` / `max` / `avg` / `median` with no number at all to read;
//   · an `na` cell anywhere else than in `min`, `max`, `avg`, `median`, `det`, `sum` with a cell, and the
//     members that only move cells (`transpose`, `reverse`, `swap_*`, `reshape`, `concat`, `copy`…);
//   · sizes that do not fit (`sum`, `diff`, `mult`, `concat`, `reshape`), and a matrix that is not square
//     where one is needed;
//   · `inv` of a nearly singular matrix, `pinv` of one with dependent rows or columns, `rank` where rounding
//     decides, `pow` below 1; `sort` of equal keys on different rows;
//   · `eigenvalues` / `eigenvectors` of a matrix that is not symmetric, and `eigenvectors` past 2×2 (the sign
//     of a vector is a convention, read on a 2×2 only);
//   · `is_antisymmetric` with a filled diagonal beside filled cells, and `is_stochastic` where the rows add
//     up to 1 and the columns do not (or the reverse).
//
// ⭐ BUDGET: a member charges `ARRAY_OPERATIONS` for the cells it touches (`det`, `inv`, `mult`, `eigen…`:
// their real cost), and no matrix passes `ARRAY_ELEMENTS`, 100,000, TradingView's own limit. `get` and the
// size reads touch at most one cell and are counted as steps, as `array.get` is.
import { ruleVersion } from './maps.js'
import {
  transpose, multiply, factor, determinant, inverseOf, rankOf, symmetricEigen,
} from './matrixMath.js'

const MATRIX_TAG = Symbol.for('uct.pine.matrix')

/** Is this runtime value a matrix? The test is a Symbol, never the shape. */
export const isMatrix = (v) => !!(v && typeof v === 'object' && v[MATRIX_TAG] === true)

/** `{rows, cols, cells, elem}` — `cells` one array per row; `cols` is kept apart so a
 *  matrix with no rows still knows its column count. `elem` is the `<type>` it was
 *  created with (`'float'`, `'int'`, a user type…), or null. */
const makeMatrix = (rows, cols, cells, elem) => ({ [MATRIX_TAG]: true, rows, cols, cells, elem: elem || null })

/** For `vmState.js` (encode / checkpoint): build a matrix from its parts. */
export const matrixFromParts = (rows, cols, cells, elem) => makeMatrix(rows, cols, cells, elem)

/** What a new matrix holds when no initial value is given: `na`, and `false` in a `matrix<bool>`
 *  (grid-check-3 B01, E01). A type that is not here was not read. */
const DEFAULT_CELL = Object.freeze({ float: NaN, int: NaN, string: NaN, bool: 0, color: NaN })
/** ⭐ ENGINE 149 (`hist-check-281` v6, `-282` v5, 391 bars): `matrix.new<line>(2, 3)`, `<label>`, `<box>` and `<color>` hold `na`; a
 *  `<bool>` holds false in v6 and `na` before it. A drawing's `na` is a value of a run that holds its drawings only. */
const DRAWING_CELLS = new Set(['line', 'label', 'box', 'linefill', 'polyline', 'table'])
const defaultCell = (typeArg, budget) => {
  if (typeArg === 'bool' && ruleVersion(budget) < 6) return NaN
  if (DRAWING_CELLS.has(typeArg) && budget && budget.objectsInRun === true) return NaN
  return Object.hasOwn(DEFAULT_CELL, typeArg) ? DEFAULT_CELL[typeArg] : undefined
}
/** The types whose default row or column of `na` was read (`add_row`, `add_col`). */
const NUMERIC = new Set(['float', 'int'])

export const W6M1 = 'this has not been compared with TradingView, so the run stops here rather than '
  + 'drawing a guessed value (W6-M1)'

/**
 * The `matrix.*` members, built against `collections.js`'s error class and its
 * unfilled-element test (handed in, so this module imports nothing from it).
 * @param {{CollectionError: Function, isUnfilled: Function}} deps
 */
export function buildMatrixFns({ CollectionError, isUnfilled }) {
  const unpinned = (what) => new CollectionError(`${what} — ${W6M1}`)
  const isNa = (v) => typeof v === 'number' && Number.isNaN(v)

  /** A row or column count: a whole number ≥ 0. `na` is a W6-M1 question (a corpus
   *  script writes `matrix.new<float>(na, n, na)`). */
  const countArg = (v, what, which) => {
    if (isNa(v)) throw unpinned(`${what} with an \`na\` ${which} count`)
    if (!Number.isInteger(v) || v < 0) throw unpinned(`${what} with ${which} count ${v}`)
    return v
  }
  /** An index into `[0, n)`. ⛔ Outside it (a negative index included) the run STOPS
   *  by name: the entries say only "Indexing … starts at zero". */
  const indexArg = (v, n, what, which) => {
    if (!Number.isInteger(v) || v < 0 || v >= n) {
      throw unpinned(`${what}: ${which} index ${v} is outside a matrix with ${n} ${which}${n === 1 ? '' : 's'} `
        + '(Pine stops the script on an index outside the matrix, never answering na)')
    }
    return v
  }
  /** A `[from, to)` range; `to` exclusive, defaults stated by the entries. */
  const rangeArg = (a, i, n, what, which) => {
    const from = a.length > i ? a[i] : 0
    const to = a.length > i + 1 ? a[i + 1] : n
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > n || from > to) {
      throw unpinned(`${what}: the ${which} range [${from}, ${to}) over a matrix with ${n} ${which}s`)
    }
    return [from, to]
  }
  const cellCount = (m) => m.rows * m.cols
  const size = (m) => `${m.rows}×${m.cols}`
  const touch = (budget, n) => budget.charge('ARRAY_OPERATIONS', Math.max(1, n))
  /** A NEW matrix, inside the element limit. `cells` is asked for only once there is room. */
  const fresh = (budget, rows, cols, elem, cells) => {
    budget.peak('ARRAY_ELEMENTS', rows * cols)
    return makeMatrix(rows, cols, cells(), elem)
  }
  /** Every cell, row by row; a cell that is not a number is no operand of arithmetic. */
  const allCells = (m, what) => {
    const xs = m.cells.flat()
    if (xs.some((v) => typeof v !== 'number')) {
      throw new CollectionError(`${what} over a non-numeric element — this runtime reduces numbers only`)
    }
    return xs
  }
  /** The numbers of a matrix that must hold nothing else, and at least one. */
  const allNumbers = (m, what) => {
    const xs = allCells(m, what)
    if (!xs.length) throw unpinned(`${what} of an empty matrix`)
    if (xs.some(isNa)) throw unpinned(`${what} over an \`na\` element`)
    return xs
  }
  /** The numbers left when `na` cells are skipped (grid-check-3 V01, V02, V03, E02). */
  const numbersLeft = (a, budget, what) => {
    touch(budget, cellCount(a[0]))
    const xs = allCells(a[0], what).filter((v) => !isNa(v))
    if (!xs.length) throw unpinned(`${what} of ${cellCount(a[0]) ? 'a matrix whose every cell is `na`' : 'an empty matrix'}`)
    return xs
  }
  const square = (m, what) => {
    if (m.rows !== m.cols) throw unpinned(`${what} of a ${size(m)} matrix, which is not square`)
    if (!m.rows) throw unpinned(`${what} of an empty matrix`)
    return m.rows
  }
  /** `sum` / `diff`: cell by cell, with a second matrix or one number. */
  const cellwise = (what, op, naCells) => (a, budget) => {
    const [m, b] = a
    touch(budget, cellCount(m))
    if (!isMatrix(b) && typeof b !== 'number') {
      throw new CollectionError(`${what} takes a matrix or a number as its second argument`)
    }
    if (isMatrix(b) && (b.rows !== m.rows || b.cols !== m.cols)) throw unpinned(`${what} of a ${size(m)} and a ${size(b)} matrix`)
    if (!isMatrix(b) && isNa(b)) throw unpinned(`${what} with an \`na\` scalar`)
    for (const x of isMatrix(b) ? [m, b] : [m]) if (naCells) allCells(x, what); else allNumbers(x, what)
    return fresh(budget, m.rows, m.cols, 'float',
      () => m.cells.map((row, r) => row.map((v, c) => op(v, isMatrix(b) ? b.cells[r][c] : b))))
  }
  /** The inverse of square rows, or the stop TradingView makes (RE10097). */
  const invert = (rows, what) => {
    const f = factor(rows)
    if (!f) {
      throw new CollectionError(`${what}: this matrix has no inverse, because its determinant is zero. `
        + 'TradingView stops the script here too')
    }
    if (f.smallest < 1e-11) throw unpinned(`${what} of a matrix so close to having no inverse that rounding decides`)
    return inverseOf(f)
  }
  const eigen = (a, budget, what) => {
    const m = a[0]
    const n = square(m, what)
    allNumbers(m, what)
    touch(budget, n * n * n)
    if (m.cells.some((row, r) => row.some((v, c) => v !== m.cells[c][r]))) throw unpinned(`${what} of a matrix that is not symmetric`)
    const out = symmetricEigen(m.cells, (turns) => touch(budget, turns * n))
    if (!out) throw new CollectionError(`${what}: the values did not settle, so nothing is drawn`)
    return out
  }
  const swap = (what, which, lines, exchange) => ({
    args: ['matrix', 'number', 'number'], returns: 'void',
    fn: (a, budget) => {
      const m = a[0]
      const [i, j] = [a[1], a[2]].map((v) => indexArg(v, lines(m), what, which))
      touch(budget, 2 * (which === 'row' ? m.cols : m.rows))
      exchange(m.cells, i, j)
    },
  })
  /** An `is_…` question: `test(m, xs)` over a matrix of numbers, 1 or 0. `needsSquare`: only a square matrix
   *  can be one, so any other answers no. */
  const question = (name, needsSquare, test) => [`matrix.is_${name}`, {
    args: ['matrix'], returns: 'number',
    fn: (a, budget) => {
      const m = a[0]
      touch(budget, cellCount(m))
      const xs = allNumbers(m, `matrix.is_${name}`)
      return (!needsSquare || m.rows === m.cols) && test(m, xs) ? 1 : 0
    },
  }]
  const everyCell = (m, ok) => m.cells.every((row, r) => row.every((v, c) => ok(v, r, c)))

  /** ⛔ An array handed in whole (`add_row(m, i, arr)`) whose fill has never been
   *  measured (`collections.js::UNFILLED`) would let `matrix.get` hand the marker back. */
  const cellsFrom = (arr, what) => {
    if (arr.some(isUnfilled)) {
      throw new CollectionError(`${what}: the array holds an element whose fill value has not been measured`)
    }
    return arr.slice()
  }
  /** The `na` row / column the entries insert by default — a value only a numeric matrix holds. */
  const naLine = (m, n, what) => {
    if (!NUMERIC.has(m.elem)) throw unpinned(`${what} with no array on a \`matrix<${m.elem || '?'}>\` (an \`na\` element of that type)`)
    return new Array(n).fill(NaN)
  }
  const MATRIX_FNS = {
    // "matrix.new<type>(rows, columns, initial_value)": rows / columns "Optional. The
    // default value is 0"; initial_value "Optional. The default is 'na'".
    'matrix.new': {
      args: ['number', 'number', 'any'], returns: 'matrix', generic: true, minArgs: 0, maxArgs: 3,
      fn: (a, budget, typeArg) => {
        const rows = a.length > 0 ? countArg(a[0], 'matrix.new', 'row') : 0
        const cols = a.length > 1 ? countArg(a[1], 'matrix.new', 'column') : 0
        budget.peak('ARRAY_ELEMENTS', rows * cols)
        touch(budget, rows * cols)
        let init
        if (a.length > 2) init = a[2]
        else if (rows * cols === 0) init = NaN // no element exists to hold the default
        else if (defaultCell(typeArg, budget) !== undefined) init = defaultCell(typeArg, budget)
        else throw unpinned(`matrix.new<${typeArg || '?'}>(${rows}, ${cols}) with no initial value (an \`na\` element of that type)`)
        const cells = []
        for (let r = 0; r < rows; r += 1) cells.push(new Array(cols).fill(init))
        return makeMatrix(rows, cols, cells, typeArg)
      },
    },
    'matrix.rows': { args: ['matrix'], returns: 'number', fn: (a) => a[0].rows },
    'matrix.columns': { args: ['matrix'], returns: 'number', fn: (a) => a[0].cols },
    'matrix.elements_count': { args: ['matrix'], returns: 'number', fn: (a) => a[0].rows * a[0].cols },
    'matrix.get': {
      args: ['matrix', 'number', 'number'], returns: 'any',
      fn: (a) => {
        const m = a[0]
        return m.cells[indexArg(a[1], m.rows, 'matrix.get', 'row')][indexArg(a[2], m.cols, 'matrix.get', 'column')]
      },
    },
    'matrix.set': {
      args: ['matrix', 'number', 'number', 'any'], returns: 'void',
      fn: (a, budget) => {
        const m = a[0]
        budget.charge('ARRAY_OPERATIONS', 1)
        m.cells[indexArg(a[1], m.rows, 'matrix.set', 'row')][indexArg(a[2], m.cols, 'matrix.set', 'column')] = a[3]
      },
    },
    // "creates a one-dimensional array from the elements of a matrix row": a NEW array
    'matrix.row': {
      args: ['matrix', 'number'], returns: 'array',
      fn: (a, budget) => {
        const m = a[0]
        budget.peak('ARRAY_ELEMENTS', m.cols)
        touch(budget, m.cols)
        const r = indexArg(a[1], m.rows, 'matrix.row', 'row')
        // ⛔ HONESTY-SWEEP item 3 — a ZERO-LENGTH row read out of a k×0 matrix, the read twin
        // of review N1's zero-length `add_row` (W6-M1 row D05).
        if (m.cols === 0) throw unpinned(`matrix.row of a zero-length row out of a matrix of ${m.rows}×${m.cols}`)
        return m.cells[r].slice()
      },
    },
    'matrix.col': {
      args: ['matrix', 'number'], returns: 'array',
      fn: (a, budget) => {
        const m = a[0]
        const c = indexArg(a[1], m.cols, 'matrix.col', 'column')
        // ⛔ HONESTY-SWEEP item 3 — a ZERO-LENGTH column out of a 0×k matrix (W6-M1 row D06).
        if (m.rows === 0) throw unpinned(`matrix.col of a zero-length column out of a matrix of ${m.rows}×${m.cols}`)
        budget.peak('ARRAY_ELEMENTS', m.rows)
        touch(budget, m.rows)
        return m.cells.map((row) => row[c])
      },
    },
    // "Inserts a new row at the `row` index": `row` "Must be a value from 0 to
    // `matrix.rows(id)`… The default is `matrix.rows(id)`"; `array_id` "If the matrix is
    // empty, the array can be of any size. Otherwise, its size must equal
    // `matrix.columns(id)`. By default, the function inserts a row of na values."
    'matrix.add_row': {
      args: ['matrix', 'number', 'array'], returns: 'void', minArgs: 1, maxArgs: 3,
      fn: (a, budget) => {
        const m = a[0]
        const at = a.length > 1 ? a[1] : m.rows
        if (!Number.isInteger(at) || at < 0 || at > m.rows) {
          throw unpinned(`matrix.add_row: row index ${at} outside 0 to ${m.rows} (Pine stops the script here)`)
        }
        let line
        if (a.length > 2) {
          const arr = a[2]
          if (m.cols > 0 && m.rows > 0 && arr.length !== m.cols) {
            throw new CollectionError(`matrix.add_row: the array holds ${arr.length} value${arr.length === 1 ? '' : 's'} and the matrix has `
              + `${m.cols} column${m.cols === 1 ? '' : 's'}; they must be the same number. TradingView stops the script here too`)
          }
          const empty = m.rows === 0 && m.cols === 0
          if (!arr.length || (!empty && arr.length !== m.cols)) throw unpinned(`matrix.add_row: an array of ${arr.length} into a matrix of ${size(m)}`)
          line = cellsFrom(arr, 'matrix.add_row')
        } else line = naLine(m, m.cols, 'matrix.add_row') // as many `na` as there are columns, none included
        touch(budget, line.length)
        budget.peak('ARRAY_ELEMENTS', (m.rows + 1) * line.length)
        m.cells.splice(at, 0, line)
        m.rows += 1
        m.cols = line.length
      },
    },
    'matrix.add_col': {
      args: ['matrix', 'number', 'array'], returns: 'void', minArgs: 1, maxArgs: 3,
      fn: (a, budget) => {
        const m = a[0]
        const at = a.length > 1 ? a[1] : m.cols
        if (!Number.isInteger(at) || at < 0 || at > m.cols) {
          throw unpinned(`matrix.add_col: column index ${at} outside 0 to ${m.cols} (Pine stops the script here)`)
        }
        const empty = m.rows === 0 && m.cols === 0
        let line
        if (a.length > 2) {
          const arr = a[2]
          if (!arr.length || (!empty && arr.length !== m.rows)) throw unpinned(`matrix.add_col: an array of ${arr.length} into a matrix of ${size(m)}`)
          line = cellsFrom(arr, 'matrix.add_col')
        } else line = naLine(m, m.rows, 'matrix.add_col')
        touch(budget, line.length)
        budget.peak('ARRAY_ELEMENTS', line.length * (m.cols + 1))
        if (empty) {
          for (const v of line) m.cells.push([v])
          m.rows = line.length
        } else {
          for (let r = 0; r < m.rows; r += 1) m.cells[r].splice(at, 0, line[r])
        }
        m.cols += 1
      },
    },
    // "removes the row at `row` index … and returns an array containing the removed row's values".
    // Left out, the index is the last one (grid-check-3 E06, E07). Removing the last row keeps the column
    // count, and the reverse (R01-R04).
    'matrix.remove_row': {
      args: ['matrix', 'number'], returns: 'array', minArgs: 1, maxArgs: 2,
      fn: (a, budget) => {
        const m = a[0]
        const r = indexArg(a.length > 1 ? a[1] : m.rows - 1, m.rows, 'matrix.remove_row', 'row')
        touch(budget, m.cols)
        m.rows -= 1
        return m.cells.splice(r, 1)[0]
      },
    },
    'matrix.remove_col': {
      args: ['matrix', 'number'], returns: 'array', minArgs: 1, maxArgs: 2,
      fn: (a, budget) => {
        const m = a[0]
        const c = indexArg(a.length > 1 ? a[1] : m.cols - 1, m.cols, 'matrix.remove_col', 'column')
        touch(budget, m.rows)
        m.cols -= 1
        return m.cells.map((row) => row.splice(c, 1)[0])
      },
    },
    // "fills a rectangular area … `from_column` to `to_column` (not including it) and
    // `from_row` to `to_row` (not including it)"; defaults 0 and `matrix.rows()` /
    // `matrix.columns()`. ⛔ A range past the matrix, reversed, or `na` stops (W6-M1).
    'matrix.fill': {
      args: ['matrix', 'any', 'number', 'number', 'number', 'number'], returns: 'void', minArgs: 2, maxArgs: 6,
      fn: (a, budget) => {
        const m = a[0]
        const [r0, r1] = rangeArg(a, 2, m.rows, 'matrix.fill', 'row')
        const [c0, c1] = rangeArg(a, 4, m.cols, 'matrix.fill', 'column')
        // ⛔ HONESTY-SWEEP item 3 — an EMPTY area (a range `from == to`, or a 0×k / k×0 matrix
        // filled whole), the twin of review N1's empty-range `submatrix` (W6-M1 row D07).
        if (r0 === r1 || c0 === c1) {
          throw unpinned(`matrix.fill of an empty area (rows [${r0}, ${r1}), columns [${c0}, ${c1}))`)
        }
        budget.charge('ARRAY_OPERATIONS', Math.max(1, (r1 - r0) * (c1 - c0)))
        for (let r = r0; r < r1; r += 1) for (let c = c0; c < c1; c += 1) m.cells[r][c] = a[1]
      },
    },
    // "extracts a submatrix … `from_row` (inclusive) … `to_row` (non inclusive)", a NEW matrix
    'matrix.submatrix': {
      args: ['matrix', 'number', 'number', 'number', 'number'], returns: 'matrix', minArgs: 1, maxArgs: 5,
      fn: (a, budget) => {
        const m = a[0]
        const [r0, r1] = rangeArg(a, 1, m.rows, 'matrix.submatrix', 'row')
        const [c0, c1] = rangeArg(a, 3, m.cols, 'matrix.submatrix', 'column')
        // ⛔ review N1 — an EMPTY range (from == to) would give a 0×k or k×0 matrix, a shape no
        // sentence pins (W6-M1)
        if (r0 === r1 || c0 === c1) {
          throw unpinned(`matrix.submatrix of an empty range (rows [${r0}, ${r1}), columns [${c0}, ${c1}))`)
        }
        budget.peak('ARRAY_ELEMENTS', (r1 - r0) * (c1 - c0))
        touch(budget, (r1 - r0) * (c1 - c0))
        const cells = []
        for (let r = r0; r < r1; r += 1) cells.push(m.cells[r].slice(c0, c1))
        return makeMatrix(r1 - r0, c1 - c0, cells, m.elem)
      },
    },
    // "creates a new matrix which is a copy of the original"
    'matrix.copy': {
      args: ['matrix'], returns: 'matrix',
      fn: (a, budget) => {
        const m = a[0]
        touch(budget, cellCount(m))
        return fresh(budget, m.rows, m.cols, m.elem, () => m.cells.map((row) => row.slice()))
      },
    },
    // `na` cells are skipped by these four; a `matrix<int>` average keeps its fraction (V01-V04, E02)
    'matrix.min': {
      args: ['matrix'], returns: 'number',
      fn: (a, budget) => numbersLeft(a, budget, 'matrix.min').reduce((lo, v) => (v < lo ? v : lo)),
    },
    'matrix.max': {
      args: ['matrix'], returns: 'number',
      fn: (a, budget) => numbersLeft(a, budget, 'matrix.max').reduce((hi, v) => (v > hi ? v : hi)),
    },
    'matrix.avg': {
      args: ['matrix'], returns: 'number',
      fn: (a, budget) => {
        const xs = numbersLeft(a, budget, 'matrix.avg')
        return xs.reduce((s, v) => s + v, 0) / xs.length
      },
    },
    'matrix.median': {
      args: ['matrix'], returns: 'number',
      fn: (a, budget) => {
        const xs = numbersLeft(a, budget, 'matrix.median').sort((x, y) => x - y)
        const half = xs.length >> 1
        return xs.length % 2 ? xs[half] : (xs[half - 1] + xs[half]) / 2
      },
    },
    // the most frequent value; of several equally frequent ones the smallest (the reference)
    'matrix.mode': {
      args: ['matrix'], returns: 'number',
      fn: (a, budget) => {
        touch(budget, cellCount(a[0]))
        const seen = new Map()
        for (const v of allNumbers(a[0], 'matrix.mode')) seen.set(v, (seen.get(v) || 0) + 1)
        return [...seen].reduce((best, x) => (x[1] > best[1] || (x[1] === best[1] && x[0] < best[0]) ? x : best))[0]
      },
    },
    // a sum with an `na` cell is `na` there (S02), and a `matrix<int>` plus a fraction keeps it (S01)
    'matrix.sum': { args: ['matrix', 'any'], returns: 'matrix', fn: cellwise('matrix.sum', (x, y) => x + y, true) },
    'matrix.diff': { args: ['matrix', 'any'], returns: 'matrix', fn: cellwise('matrix.diff', (x, y) => x - y, false) },
    // by a matrix, a number, or an array read as one column (which answers an array)
    'matrix.mult': {
      args: ['matrix', 'any'], returns: 'matrix',
      fn: (a, budget) => {
        const [m, b] = a
        allNumbers(m, 'matrix.mult')
        if (typeof b === 'number') {
          if (isNa(b)) throw unpinned('matrix.mult with an `na` scalar')
          touch(budget, cellCount(m))
          return fresh(budget, m.rows, m.cols, 'float', () => m.cells.map((row) => row.map((v) => v * b)))
        }
        const list = Array.isArray(b)
        if (!list && !isMatrix(b)) throw new CollectionError('matrix.mult takes a matrix, an array or a number as its second argument')
        const right = list ? makeMatrix(b.length, 1, cellsFrom(b, 'matrix.mult').map((v) => [v]), 'float') : b
        if (right.rows !== m.cols) {
          throw unpinned(`matrix.mult of a ${size(m)} matrix and ${list ? `an array of ${b.length}` : `a ${size(b)} matrix`}`)
        }
        allNumbers(right, 'matrix.mult')
        touch(budget, m.rows * m.cols * right.cols)
        const out = fresh(budget, m.rows, right.cols, 'float', () => multiply(m.cells, right.cells))
        return list ? out.cells.map((row) => row[0]) : out
      },
    },
    'matrix.pow': {
      args: ['matrix', 'number'], returns: 'matrix',
      fn: (a, budget) => {
        const [m, power] = a
        const n = square(m, 'matrix.pow')
        allNumbers(m, 'matrix.pow')
        if (!Number.isInteger(power) || power < 1) throw unpinned(`matrix.pow to the power ${power}`)
        return fresh(budget, n, n, 'float', () => {
          let out = m.cells.map((row) => row.slice())
          for (let k = 1; k < power; k += 1) {
            touch(budget, n * n * n)
            out = multiply(out, m.cells)
          }
          return out
        })
      },
    },
    'matrix.kron': {
      args: ['matrix', 'matrix'], returns: 'matrix',
      fn: (a, budget) => {
        const [m, b] = a
        allNumbers(m, 'matrix.kron')
        allNumbers(b, 'matrix.kron')
        const [rows, cols] = [m.rows * b.rows, m.cols * b.cols]
        touch(budget, rows * cols)
        return fresh(budget, rows, cols, 'float', () => Array.from({ length: rows }, (_, r) => Array.from({ length: cols },
          (__, c) => m.cells[Math.floor(r / b.rows)][Math.floor(c / b.cols)] * b.cells[r % b.rows][c % b.cols])))
      },
    },
    'matrix.transpose': {
      args: ['matrix'], returns: 'matrix',
      fn: (a, budget) => {
        const m = a[0]
        touch(budget, cellCount(m))
        return fresh(budget, m.cols, m.rows, m.elem, () => (m.rows ? transpose(m.cells) : Array.from({ length: m.cols }, () => [])))
      },
    },
    // `na` with an `na` cell (E03), 0 for a singular matrix (E04)
    'matrix.det': {
      args: ['matrix'], returns: 'number',
      fn: (a, budget) => {
        const n = square(a[0], 'matrix.det')
        touch(budget, n * n * n)
        return allCells(a[0], 'matrix.det').some(isNa) ? NaN : determinant(a[0].cells)
      },
    },
    'matrix.trace': {
      args: ['matrix'], returns: 'number',
      fn: (a, budget) => {
        touch(budget, square(a[0], 'matrix.trace'))
        allNumbers(a[0], 'matrix.trace')
        return a[0].cells.reduce((s, row, i) => s + row[i], 0)
      },
    },
    'matrix.rank': {
      args: ['matrix'], returns: 'number',
      fn: (a, budget) => {
        const m = a[0]
        allNumbers(m, 'matrix.rank')
        touch(budget, cellCount(m) * Math.min(m.rows, m.cols))
        const rank = rankOf(m.cells)
        if (rank === null) throw unpinned('matrix.rank of a matrix whose rows are so nearly dependent that rounding decides')
        return rank
      },
    },
    'matrix.inv': {
      args: ['matrix'], returns: 'matrix',
      fn: (a, budget) => {
        const n = square(a[0], 'matrix.inv')
        allNumbers(a[0], 'matrix.inv')
        touch(budget, 2 * n * n * n)
        return fresh(budget, n, n, 'float', () => invert(a[0].cells, 'matrix.inv'))
      },
    },
    // through the smaller of the two square products, which is how TradingView's doubles come out
    'matrix.pinv': {
      args: ['matrix'], returns: 'matrix',
      fn: (a, budget) => {
        const m = a[0]
        allNumbers(m, 'matrix.pinv')
        const [few, many] = [Math.min(m.rows, m.cols), Math.max(m.rows, m.cols)]
        touch(budget, 2 * few * few * (few + many) + few * cellCount(m))
        if (rankOf(m.cells) !== few) throw unpinned('matrix.pinv of a matrix with dependent rows or columns')
        const t = transpose(m.cells)
        return fresh(budget, m.cols, m.rows, 'float', () => (m.rows <= m.cols
          ? multiply(t, invert(multiply(m.cells, t), 'matrix.pinv'))
          : multiply(invert(multiply(t, m.cells), 'matrix.pinv'), t)))
      },
    },
    // largest first (B31, B32); each vector is a COLUMN, in the values' order (B33, B34)
    'matrix.eigenvalues': {
      args: ['matrix'], returns: 'array',
      fn: (a, budget) => eigen(a, budget, 'matrix.eigenvalues').values,
    },
    'matrix.eigenvectors': {
      args: ['matrix'], returns: 'matrix',
      fn: (a, budget) => {
        const n = a[0].rows
        if (n > 2) throw unpinned(`matrix.eigenvectors of a ${size(a[0])} matrix (which way each vector points)`)
        const { vectors } = eigen(a, budget, 'matrix.eigenvectors')
        return fresh(budget, n, n, 'float', () => vectors)
      },
    },
    // ── changed in place ──
    'matrix.reverse': {
      args: ['matrix'], returns: 'void',
      fn: (a, budget) => {
        touch(budget, cellCount(a[0]))
        a[0].cells.reverse().forEach((row) => row.reverse())
      },
    },
    'matrix.swap_rows': swap('matrix.swap_rows', 'row', (m) => m.rows, (cells, i, j) => { [cells[i], cells[j]] = [cells[j], cells[i]] }),
    'matrix.swap_columns': swap('matrix.swap_columns', 'column', (m) => m.cols, (cells, i, j) => {
      for (const row of cells) [row[i], row[j]] = [row[j], row[i]]
    }),
    // the same cells, read row by row, in the new shape
    'matrix.reshape': {
      args: ['matrix', 'number', 'number'], returns: 'void',
      fn: (a, budget) => {
        const m = a[0]
        const rows = countArg(a[1], 'matrix.reshape', 'row')
        const cols = countArg(a[2], 'matrix.reshape', 'column')
        if (!cellCount(m) || rows * cols !== cellCount(m)) throw unpinned(`matrix.reshape of a ${size(m)} matrix to ${rows}×${cols}`)
        touch(budget, cellCount(m))
        const xs = m.cells.flat()
        m.cells = Array.from({ length: rows }, (_, r) => xs.slice(r * cols, (r + 1) * cols))
        m.rows = rows
        m.cols = cols
      },
    },
    // whole rows, by one column; column 0 and ascending when left out
    'matrix.sort': {
      args: ['matrix', 'number', 'string'], returns: 'void', minArgs: 1, maxArgs: 3,
      fn: (a, budget) => {
        const m = a[0]
        const c = indexArg(a.length > 1 ? a[1] : 0, m.cols, 'matrix.sort', 'column')
        const way = a.length > 2 ? a[2] : 'ascending'
        if (way !== 'ascending' && way !== 'descending') {
          throw new CollectionError(`matrix.sort: the order is \`order.ascending\` or \`order.descending\`, got ${way}`)
        }
        touch(budget, cellCount(m))
        const keys = m.cells.map((row) => row[c])
        if (keys.some((v) => typeof v !== 'number' || isNa(v))) throw unpinned('matrix.sort by a column that holds text or `na`')
        // ⭐⭐ ROWS THAT TIE KEEP THEIR ORDER GOING UP, AND ARE REVERSED GOING DOWN, as `array.sort_indices` ranks them:
        // hist-check-92 (6, 40 and 100 rows, four values), every place of both orders. ⚰️ A tie stopped the run.
        const up = m.cells.slice().sort((x, y) => x[c] - y[c])
        m.cells = way === 'ascending' ? up : up.reverse()
      },
    },
    // the second matrix's rows go under the first one's, which is changed and handed back
    'matrix.concat': {
      args: ['matrix', 'matrix'], returns: 'matrix',
      fn: (a, budget) => {
        const [m, b] = a
        if (!cellCount(m) || !cellCount(b) || m.cols !== b.cols) throw unpinned(`matrix.concat of a ${size(m)} and a ${size(b)} matrix`)
        budget.peak('ARRAY_ELEMENTS', cellCount(m) + cellCount(b))
        touch(budget, cellCount(b))
        m.cells.push(...b.cells.map((row) => row.slice()))
        m.rows = m.cells.length
        return m
      },
    },
    // ── questions ──
    'matrix.is_square': { args: ['matrix'], returns: 'number', fn: (a) => (a[0].rows === a[0].cols ? 1 : 0) },
    ...Object.fromEntries([
      question('identity', true, (m) => everyCell(m, (v, r, c) => v === (r === c ? 1 : 0))),
      question('diagonal', true, (m) => everyCell(m, (v, r, c) => r === c || v === 0)),
      question('antidiagonal', true, (m) => everyCell(m, (v, r, c) => r + c === m.rows - 1 || v === 0)),
      question('symmetric', true, (m) => everyCell(m, (v, r, c) => v === m.cells[c][r])),
      // ⚠️ TradingView calls the IDENTITY antisymmetric (B38), so its test does not look at the diagonal
      // there. A filled diagonal beside filled cells was not read.
      question('antisymmetric', true, (m) => {
        if (!everyCell(m, (v, r, c) => r === c || v === -m.cells[c][r])) return false
        if (m.cells.some((row, r) => row[r] !== 0) && !everyCell(m, (v, r, c) => r === c || v === 0)) {
          throw unpinned('matrix.is_antisymmetric of a matrix with numbers on its diagonal and beside it')
        }
        return true
      }),
      question('triangular', true, (m) => everyCell(m, (v, r, c) => c <= r || v === 0) || everyCell(m, (v, r, c) => c >= r || v === 0)),
      question('binary', false, (m, xs) => xs.every((v) => v === 0 || v === 1)),
      question('zero', false, (m, xs) => xs.every((v) => v === 0)),
      question('stochastic', false, (m, xs) => {
        if (xs.some((v) => v < 0)) return false
        const sums = [m.cells, transpose(m.cells)].map((lines) => lines.map((line) => line.reduce((s, v) => s + v, 0)))
        const [exact, near] = [0, 1e-9].map((off) => sums.map((xs2) => xs2.every((v) => Math.abs(v - 1) <= off)))
        if (exact[0] && exact[1]) return true
        if (near[0] || near[1]) throw unpinned('matrix.is_stochastic where only the rows or only the columns add up to exactly 1')
        return false
      }),
    ]),
  }
  return MATRIX_FNS
}

/** What each member writes (`collections.js::ARRAY_WRITES`, read by the v6 `for`
 *  bound guard): `size` the shape can change, `elements` values only, `none` reads. */
export const MATRIX_WRITES = Object.freeze({
  'matrix.new': 'none', 'matrix.rows': 'none', 'matrix.columns': 'none', 'matrix.elements_count': 'none',
  'matrix.get': 'none', 'matrix.row': 'none', 'matrix.col': 'none', 'matrix.submatrix': 'none',
  'matrix.copy': 'none', 'matrix.min': 'none', 'matrix.max': 'none', 'matrix.avg': 'none', 'matrix.sum': 'none',
  'matrix.median': 'none', 'matrix.mode': 'none', 'matrix.diff': 'none', 'matrix.mult': 'none', 'matrix.pow': 'none',
  'matrix.kron': 'none', 'matrix.transpose': 'none', 'matrix.det': 'none', 'matrix.trace': 'none', 'matrix.rank': 'none',
  'matrix.inv': 'none', 'matrix.pinv': 'none', 'matrix.eigenvalues': 'none', 'matrix.eigenvectors': 'none',
  'matrix.is_square': 'none', 'matrix.is_identity': 'none', 'matrix.is_diagonal': 'none', 'matrix.is_antidiagonal': 'none',
  'matrix.is_symmetric': 'none', 'matrix.is_antisymmetric': 'none', 'matrix.is_triangular': 'none',
  'matrix.is_binary': 'none', 'matrix.is_zero': 'none', 'matrix.is_stochastic': 'none',
  'matrix.set': 'elements', 'matrix.fill': 'elements', 'matrix.reverse': 'elements', 'matrix.sort': 'elements',
  'matrix.swap_rows': 'elements', 'matrix.swap_columns': 'elements',
  'matrix.add_row': 'size', 'matrix.add_col': 'size', 'matrix.remove_row': 'size', 'matrix.remove_col': 'size',
  'matrix.reshape': 'size', 'matrix.concat': 'size',
})
