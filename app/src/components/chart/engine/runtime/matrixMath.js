// app/src/components/chart/engine/runtime/matrixMath.js
//
// ─── THE LINEAR ALGEBRA BEHIND `matrix.*` (engine 132) ──────────────────────
//
// Plain arrays of rows in, plain arrays out; no Pine rule lives here (`matrices.js` has them).
// Each algorithm is the one whose doubles equal TradingView's on all 692 bars of
// `grid-check-2-rddt-1d-2026-12-22` (det, inv, pinv, eigenvalues, eigenvectors: bit for bit).
// A textbook formula is equal only to the 16th digit, so do not "simplify" one.
// ⛔ Only + - * / and Math.sqrt / Math.abs: those round alike on every host (host-parity rail).

const zeros = (rows, cols) => Array.from({ length: rows }, () => new Array(cols).fill(0))

export const transpose = (a) => a[0].map((_, c) => a.map((row) => row[c]))

export function multiply(a, b) {
  return a.map((row) => b[0].map((_, c) => {
    let sum = 0
    for (let k = 0; k < b.length; k += 1) sum += row[k] * b[k][c]
    return sum
  }))
}

/** LU with row pivoting: `{lu, order, sign, smallest}`, or null when a pivot is exactly zero.
 *  `smallest` is the smallest pivot met, for a caller that must not trust a nearly singular one. */
export function factor(a) {
  const n = a.length
  const lu = a.map((row) => row.slice())
  const order = lu.map((_, i) => i)
  let sign = 1
  let smallest = Infinity
  for (let c = 0; c < n; c += 1) {
    let best = c
    for (let r = 0; r < n; r += 1) {
      let v = lu[r][c]
      for (let k = 0; k < Math.min(r, c); k += 1) v -= lu[r][k] * lu[k][c]
      lu[r][c] = v
      if (r > c && Math.abs(v) > Math.abs(lu[best][c])) best = r
    }
    if (lu[best][c] === 0) return null
    smallest = Math.min(smallest, Math.abs(lu[best][c]))
    if (best !== c) {
      [lu[best], lu[c]] = [lu[c], lu[best]];
      [order[best], order[c]] = [order[c], order[best]]
      sign = -sign
    }
    for (let r = c + 1; r < n; r += 1) lu[r][c] /= lu[c][c]
  }
  return { lu, order, sign, smallest }
}

export function determinant(a) {
  const f = factor(a)
  if (!f) return 0
  return f.lu.reduce((product, row, i) => product * row[i], f.sign)
}

/** The inverse, from `factor`'s answer. */
export function inverseOf({ lu, order }) {
  const n = lu.length
  const x = zeros(n, n)
  for (let r = 0; r < n; r += 1) x[r][order[r]] = 1
  for (let c = 0; c < n; c += 1) {
    for (let r = c + 1; r < n; r += 1) for (let j = 0; j < n; j += 1) x[r][j] -= x[c][j] * lu[r][c]
  }
  for (let c = n - 1; c >= 0; c -= 1) {
    for (let j = 0; j < n; j += 1) x[c][j] /= lu[c][c]
    for (let r = 0; r < c; r += 1) for (let j = 0; j < n; j += 1) x[r][j] -= x[c][j] * lu[r][c]
  }
  return x
}

/** How many rows are independent, or null when that hangs on rounding: a leftover above 1e-9 of the
 *  largest cell is a real one, below 1e-13 it is rounding, and between the two nobody can say. */
export function rankOf(a) {
  const m = a.map((row) => row.slice())
  const largest = (from) => {
    let at = [from, from]
    for (let r = from; r < m.length; r += 1) {
      for (let c = from; c < m[0].length; c += 1) if (Math.abs(m[r][c]) > Math.abs(m[at[0]][at[1]])) at = [r, c]
    }
    return at
  }
  let scale = 0
  let rank = 0
  for (; rank < Math.min(m.length, m[0].length); rank += 1) {
    const [r, c] = largest(rank)
    const pivot = Math.abs(m[r][c])
    if (rank === 0) scale = pivot
    if (pivot <= scale * 1e-13) break
    if (pivot < scale * 1e-9) return null;
    [m[r], m[rank]] = [m[rank], m[r]]
    for (const row of m) [row[c], row[rank]] = [row[rank], row[c]]
    for (let i = rank + 1; i < m.length; i += 1) {
      const f = m[i][rank] / m[rank][rank]
      for (let j = rank; j < m[0].length; j += 1) m[i][j] -= f * m[rank][j]
    }
  }
  return rank
}

/** A symmetric matrix as three diagonals: the middle one, the one beside it, and the turn `q` that
 *  leads back (Householder). */
function tridiagonal(a) {
  const n = a.length
  const h = a.map((row) => row.slice())
  const main = []
  const side = []
  for (let k = 0; k < n - 1; k += 1) {
    const v = h[k]
    main.push(v[k])
    let norm = 0
    for (let j = k + 1; j < n; j += 1) norm += v[j] * v[j]
    const s = v[k + 1] > 0 ? -Math.sqrt(norm) : Math.sqrt(norm)
    side.push(s)
    if (s === 0) continue
    v[k + 1] -= s
    const beta = -1 / (s * v[k + 1])
    const z = new Array(n).fill(0)
    for (let i = k + 1; i < n; i += 1) {
      let zi = v[i] * h[i][i]
      for (let j = i + 1; j < n; j += 1) {
        zi += h[i][j] * v[j]
        z[j] += h[i][j] * v[i]
      }
      z[i] = beta * (z[i] + zi)
    }
    let gamma = 0
    for (let i = k + 1; i < n; i += 1) gamma += z[i] * v[i]
    gamma *= beta / 2
    for (let i = k + 1; i < n; i += 1) z[i] -= gamma * v[i]
    for (let i = k + 1; i < n; i += 1) for (let j = i; j < n; j += 1) h[i][j] -= v[i] * z[j] + z[i] * v[j]
  }
  main.push(h[n - 1][n - 1])
  const qt = zeros(n, n)
  qt[0][0] = 1
  for (let k = n - 1; k >= 1; k -= 1) {
    const v = h[k - 1]
    qt[k][k] = 1
    if (side[k - 1] === 0) continue
    const inv = 1 / (side[k - 1] * v[k])
    const beta = 1 / side[k - 1]
    qt[k][k] = 1 + beta * v[k]
    for (let i = k + 1; i < n; i += 1) qt[k][i] = beta * v[i]
    for (let j = k + 1; j < n; j += 1) {
      let b = 0
      for (let i = k + 1; i < n; i += 1) b += qt[j][i] * v[i]
      b *= inv
      qt[j][k] = b * v[k]
      for (let i = k + 1; i < n; i += 1) qt[j][i] += b * v[i]
    }
  }
  return { main, side, q: transpose(qt) }
}

/** The eigenvalues of a symmetric matrix, largest first, and their vectors as the columns of
 *  `vectors`; null when 30 sweeps do not settle one. `sweep(rotations)` is told of every sweep's work. */
export function symmetricEigen(a, sweep) {
  const n = a.length
  const { main: d, side, q: z } = tridiagonal(a)
  const e = [...side, 0]
  for (let j = 0; j < n; j += 1) {
    for (let tries = 0; ; tries += 1) {
      let m = j
      for (; m < n - 1; m += 1) {
        const near = Math.abs(d[m]) + Math.abs(d[m + 1])
        if (Math.abs(e[m]) + near === near) break
      }
      if (m === j) break
      if (tries === 30) return null
      sweep(m - j)
      let q = (d[j + 1] - d[j]) / (2 * e[j])
      let t = Math.sqrt(1 + q * q)
      q = d[m] - d[j] + e[j] / (q < 0 ? q - t : q + t)
      let u = 0
      let s = 1
      let c = 1
      let i = m - 1
      for (; i >= j; i -= 1) {
        const p = s * e[i]
        const h = c * e[i]
        if (Math.abs(p) >= Math.abs(q)) {
          c = q / p
          t = Math.sqrt(c * c + 1)
          e[i + 1] = p * t
          s = 1 / t
          c *= s
        } else {
          s = p / q
          t = Math.sqrt(s * s + 1)
          e[i + 1] = q * t
          c = 1 / t
          s *= c
        }
        if (e[i + 1] === 0) {
          d[i + 1] -= u
          e[m] = 0
          break
        }
        q = d[i + 1] - u
        t = (d[i] - q) * s + 2 * c * h
        u = s * t
        d[i + 1] = q + u
        q = c * t - h
        for (const row of z) {
          const right = row[i + 1]
          row[i + 1] = s * row[i] + c * right
          row[i] = c * row[i] - s * right
        }
      }
      if (t === 0 && i >= j) continue
      d[j] -= u
      e[j] = q
      e[m] = 0
    }
  }
  const order = d.map((_, i) => i).sort((x, y) => d[y] - d[x])
  return { values: order.map((i) => d[i]), vectors: z.map((row) => order.map((i) => row[i])) }
}
