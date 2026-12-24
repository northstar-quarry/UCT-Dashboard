// app/src/components/chart/engine/runtime/condHistory.js
//
// ─── THE HISTORY OF CODE THAT DOES NOT RUN ON EVERY BAR ───
//
// Captured 2026-12-12 (`vw-block-local-deep`, NYSE:RDDT 685 bars and AMEX:SPY 8,526, both from the listing): inside an
// `if` that skips bars, `x[k]` is what the name held k BARS back, and a bar the block skipped carries the last run's
// value forward. It is not "k runs back" (wrong on 173 of 325 RDDT runs at k = 2). The same reading fits what
// `ta.change(x, n)`, `ta.mom` and `ta.roc` subtract (`vw-w4-arm-runs` C01 / C02, `vw-cond-builtins`).
//
// Two-input kernels in `CARRIED2`'s shape `(st, off, first, second, n)`, so the VM drives them with the opcode it has.
// They live here, not in `interpret.js`: they have no columnar or Python twin, because a column runs on every bar.
import { exactSum } from '../ast/interpret.js'
import { pineLe } from '../pineCompare.js'

/** ring of the last n + 1 writes: [cursor, count, bar_0, value_0, …] */
const CARRY_CELLS = (n) => 2 + 2 * (n + 1)
function carryInit(st, off, n) { st.fill(NaN, off, off + CARRY_CELLS(n)); st[off] = 0; st[off + 1] = 0 }
/** `first` is this bar's index, `second` the value written on it. Answers the value of the newest write that is at
 *  least n bars old; `na` while there is none. Among the last n + 1 writes the oldest is always n bars old or older
 *  (each is on its own bar), so the ring never loses the answer. */
function carryStep(st, off, bar, value, n) {
  const size = n + 1
  const cur = st[off]
  st[off + 2 + 2 * cur] = bar
  st[off + 3 + 2 * cur] = value
  const count = Math.min(size, st[off + 1] + 1)
  st[off] = (cur + 1) % size
  st[off + 1] = count
  for (let j = 0; j < count; j += 1) {
    const at = off + 2 + 2 * ((cur - j + size) % size)
    if (st[at] <= bar - n) return st[at + 1]
  }
  return NaN
}

// ─── THE BUILT-INS THAT READ THEIR SOURCE'S PAST BY BARS ───
//
// Captured 2026-12-12 and 2026-12-22 (`vw-cond-builtins`, `vw-hist-callsite-kernels`, `vw-wsc-h2-change-offsets-block`,
// `hist-check-5` / `-6`), NYSE:RDDT and AMEX:SPY daily, 0 misses: `ta.wma`, `ta.hma`, `ta.swma` and `ta.percentrank`
// read `source[k]`, so on code that skips bars they read k BARS back with the last run's value carried forward.
// `ta.cci` takes its mean over the last n RUNS and its deviation over the last n BARS carried that way. One ring of the
// last n + 1 writes answers both readings (`carryStep`'s argument).
// ⛔ An `na` source follows the every-bar member (`FINITE_WINDOW.wma`'s `ffill`; an `na` anywhere for the others but `ta.percentrank`):
// what TradingView answers for one on code that skips bars is not captured, and on every bar the two agree.
/** ring of [cursor, count, finite count, last finite, bar_0, value_0, …] */
const RING_HEAD = 4
const RING_CELLS = (n) => RING_HEAD + 2 * (n + 1)
function ringInit(st, off, n) { st.fill(NaN, off, off + RING_CELLS(n)); st[off] = 0; st[off + 1] = 0; st[off + 2] = 0 }
function ringPush(st, off, bar, value, n) {
  const cur = st[off]
  st[off + RING_HEAD + 2 * cur] = bar
  st[off + RING_HEAD + 1 + 2 * cur] = value
  st[off] = (cur + 1) % (n + 1)
  st[off + 1] = Math.min(n + 1, st[off + 1] + 1)
  return cur
}
/** Adds `weight(q) * (the value k = q bars back)` for q = 0 … span - 1, newest first; `na` where one is missing. */
function sumBarsBack(st, off, cur, bar, span, n, take) {
  const size = n + 1
  const count = st[off + 1]
  let total = 0
  let j = 0
  for (let q = 0; q < span; q += 1) {
    while (j < count && st[off + RING_HEAD + 2 * ((cur - j + size) % size)] > bar - q) j += 1
    if (j >= count) return NaN
    total += take(st[off + RING_HEAD + 1 + 2 * ((cur - j + size) % size)], q)
  }
  return total
}
/** the mean of the last n RUNS, exactly rounded, as `ta.sma`'s is (`hist-check-119`) */
let _runs = new Float64Array(64)
function runsMean(st, off, cur, n) {
  if (_runs.length < n) _runs = new Float64Array(2 * n)
  for (let j = 0; j < n; j += 1) _runs[j] = st[off + RING_HEAD + 1 + 2 * ((cur - j + n + 1) % (n + 1))]
  return exactSum(_runs, 0, n - 1) / n
}
function runWmaStep(st, off, bar, value, n) {
  const live = Number.isFinite(value)
  if (live) { st[off + 2] = Math.min(n, st[off + 2] + 1); st[off + 3] = value }
  const cur = ringPush(st, off, bar, st[off + 3], n)
  if (!live || st[off + 2] < n) return NaN
  return sumBarsBack(st, off, cur, bar, n, n, (v, q) => (n - q) * v) / (n * (n + 1) / 2)
}
function runSwmaStep(st, off, bar, value, n) {
  const cur = ringPush(st, off, bar, value, n)
  return sumBarsBack(st, off, cur, bar, 4, n, (v, q) => (q === 1 || q === 2 ? 2 : 1) * v) / 6
}
function runPercentRankStep(st, off, bar, value, n) {
  const cur = ringPush(st, off, bar, value, n)
  // ⭐ ENGINE 149 — a missing value among the ones before is not one at or below this bar's: it is in the n, and not counted
  // (`hist-check-341` a2, a source blank for two bars: 80 on bar 10 and 90 on bar 11, as `percentrankAt` has it)
  const hits = sumBarsBack(st, off, cur, bar, n + 1, n, (v, q) => (q > 0 && pineLe(v, value) ? 1 : 0))
  return Number.isFinite(value) ? 100 * hits / n : NaN
}
function runCciStep(st, off, bar, value, n) {
  const cur = ringPush(st, off, bar, value, n)
  if (st[off + 1] < n) return NaN
  const mean = runsMean(st, off, cur, n)
  const dev = sumBarsBack(st, off, cur, bar, n, n, (v) => Math.abs(v - mean)) / n
  return dev === 0 ? NaN : (value - mean) / (0.015 * dev)
}

// ─── CAPTURED 2026-12-22, `hist-check-8` (v6, NYSE:RDDT 1D from its first bar), 0 misses each ───
/** `ta.dev`: the mean of the last n RUNS, the deviation over the last n BARS, a skipped one holding the last run's value. */
function runDevStep(st, off, bar, value, n) {
  const cur = ringPush(st, off, bar, value, n)
  if (st[off + 1] < n) return NaN
  const mean = runsMean(st, off, cur, n)
  return sumBarsBack(st, off, cur, bar, n, n, (v) => Math.abs(v - mean)) / n
}
/** `ta.cog`: weighted over the last n BARS, divided by the sum of the last n RUNS. */
function runCogStep(st, off, bar, value, n) {
  const cur = ringPush(st, off, bar, value, n)
  if (st[off + 1] < n) return NaN
  let total = 0
  for (let j = 0; j < n; j += 1) total += st[off + RING_HEAD + 1 + 2 * ((cur - j + n + 1) % (n + 1))]
  return -sumBarsBack(st, off, cur, bar, n, n, (v, q) => (q + 1) * v) / total
}
/** `ta.alma(source, n, offset, sigma)` (`m`): `source[k]` by BARS. */
function runAlmaStep(st, off, bar, value, n, _third, m) {
  const cur = ringPush(st, off, bar, value, n)
  const centre = m[0] * (n - 1)
  const wide = n / m[1]
  // (each weight a share of the whole first: `interpret.js::almaCol`)
  const share = new Float64Array(n)
  let norm = 0
  for (let k = 0; k < n; k += 1) { share[k] = Math.exp(-1 * Math.pow(k - centre, 2) / (2 * Math.pow(wide, 2))); norm += share[k] }
  const back = new Float64Array(n)
  if (Number.isNaN(sumBarsBack(st, off, cur, bar, n, n, (v, q) => { back[q] = v; return v }))) return NaN
  let sum = 0
  for (let k = 0; k < n; k += 1) sum += back[n - 1 - k] * (share[k] / norm)
  return sum
}
/** ⭐ `ta.linreg(source, n, offset)` (`m`). TradingView keeps the source in n + 1 cells addressed by the BAR'S NUMBER, and a
 *  bar the call did not run on leaves its cell as it was: an older value, or 0 if nothing was ever written there. So bar
 *  10 of the capture reads bar 0's value as "two bars back". Found by reading the weights off the capture. */
function linregInit(st, off, n) { st.fill(0, off, off + n + 1) }
function linregStep(st, off, bar, value, n, _third, m) {
  const size = n + 1
  st[off + (bar % size)] = value
  if (bar < n - 1) return NaN
  return fittedLine((q) => st[off + ((bar - q) % size)], n, m)
}
/** The least-squares line's value `m` bars back. ⭐ (2026-12-23) To the last digit: the bars numbered 1 to n from the oldest,
 *  every sum added in that order (`hist-check-121` a2, a3 and `-122` b4 to b7: every bar of six columns). */
function fittedLine(back, n, m) {
  if (n === 1) return back(0)
  let sx = 0
  let sxx = 0
  let sy = 0
  let sxy = 0
  for (let k = 1; k <= n; k += 1) {
    const y = back(n - k)
    sx += k
    sxx += k * k
    sy += y
    sxy += k * y
  }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx)
  return sy / n - slope * sx / n + slope + slope * (n - 1 - m)
}
/** ⭐⭐ ENGINE 149 — THE BUILT-INS THAT SORT A WINDOW, AND THE VALUES THAT ARE MISSING IN IT (`hist-check-295`, a value missing every
 *  seventh bar, and `-292` / `-296` in a loop; NYSE:CRCL daily, 391 of 391 bars in all 9 columns).
 *    · `ta.range`, `ta.mode` and `ta.median` work over the last n values there WERE; a missing one adds nothing.
 *    · `ta.percentile_linear_interpolation` and `ta.percentile_nearest_rank` keep a sorted list of the last n calls: a value goes in
 *      before the first one that is not less than it, or last; a missing one goes last; then the call that left the window is
 *      taken out, the first entry equal to it. So a missing value stays between the others where it was left, and the rank that
 *      lands on it (or beside it) is missing. ⚰️ Any missing value in the window answered `na`.
 *  state: [cursor, calls so far, the last n in the order they came, the sorted list] */
const ORDER_CELLS = (n) => 2 * n + 2
function orderInit(st, off, n) { st.fill(NaN, off, off + ORDER_CELLS(n)); st[off] = 0; st[off + 1] = 0 }
function orderStep(st, off, value, _second, n, _third, m) {
  const ranked = m[0] === 'nearest' || m[0] === 'linear'
  const came = off + 2
  const list = came + n
  if (ranked || !Number.isNaN(value)) {
    const cur = st[off]
    const left = st[came + cur]
    st[came + cur] = value
    st[off] = (cur + 1) % n
    if (st[off + 1] < n) st[off + 1] += 1
    if (ranked) {
      let at = 0
      if (Number.isNaN(value)) at = n
      else while (at < n && !(st[list + at] >= value)) at += 1
      let gone = 0
      while (gone < n && !(st[list + gone] === left || (Number.isNaN(left) && Number.isNaN(st[list + gone])))) gone += 1
      // (the new value may be the first one equal to the one leaving: then the list is what it was)
      if (at <= gone && value === left) return orderRead(st, off, list, n, m)
      if (at > gone) { for (let k = gone; k < at - 1; k += 1) st[list + k] = st[list + k + 1]; st[list + at - 1] = value }
      else { for (let k = gone; k > at; k -= 1) st[list + k] = st[list + k - 1]; st[list + at] = value }
    }
  }
  return orderRead(st, off, list, n, m)
}
function orderRead(st, off, list, n, m) {
  if (st[off + 1] < n) return NaN
  if (m[0] === 'nearest') return st[list + Math.max(0, Math.ceil(m[1] / 100 * n) - 1)]
  if (m[0] === 'linear') {
    const at = n * m[1] / 100 - 0.5
    if (at <= 0) return st[list]
    if (at >= n - 1) return st[list + n - 1]
    const lo = Math.floor(at)
    const part = at - lo
    return part === 0 ? st[list + lo] : st[list + lo] * (1 - part) + st[list + lo + 1] * part
  }
  const s = Array.from(st.subarray(off + 2, off + 2 + n)).sort((a, b) => a - b)
  if (m[0] === 'range') return s[n - 1] - s[0]
  if (m[0] === 'median') return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2
  // the most frequent value, the smallest where several are
  let best = s[0]
  let most = 0
  for (let i = 0, run = 0; i < n; i += 1) {
    run = i > 0 && s[i] === s[i - 1] ? run + 1 : 1
    if (run > most) { most = run; best = s[i] }
  }
  return best
}
/** `ta.max(source)` / `ta.min(source)`: over every run so far. */
const everStep = (beats) => (st, off, value) => {
  if (Number.isFinite(value) && (Number.isNaN(st[off]) || beats(value, st[off]))) st[off] = value
  return st[off]
}
/** ⭐ `ta.pivothigh` / `ta.pivotlow`, n = left + right + 1, `m` = [right, 1 or -1]: the bar `right` BARS back, if the call ran
 *  on it and its value is the extreme of the last n RUNS (fewer while there are fewer). Ties as `pivotCol`: allowed on the
 *  older side, not on the newer. */
function runPivotStep(st, off, bar, value, n, _third, m) {
  const cur = ringPush(st, off, bar, value, n)
  if (bar < n - 1) return NaN
  const size = n + 1
  const count = Math.min(n, st[off + 1])
  const cell = (j) => off + RING_HEAD + 2 * ((cur - j + size) % size)
  let at = -1
  for (let j = 0; j < count; j += 1) if (st[cell(j)] === bar - m[0]) { at = j; break }
  if (at < 0) return NaN
  const c = st[cell(at) + 1]
  if (Number.isNaN(c)) return NaN
  for (let j = 0; j < count; j += 1) {
    if (j === at) continue
    const x = st[cell(j) + 1]
    if (Number.isNaN(x)) { if (j > at) continue; return NaN }
    if (m[1] > 0 ? x > c : x < c) return NaN
    if (x === c && j < at) return NaN
  }
  return c
}
/** ⭐ `ta.supertrend(factor, n)`, TradingView's published body, its own `[1]`s the last RUN's and `close[1]` the chart's. Five
 *  numbers go in, so a site is stepped twice a run: (hl2, factor * atr, close), answering 0, then (bar, close[1]), answering
 *  the leg `m` (0 the line, 1 the direction). Cells: half, hl2, band, close, lower, upper, "was on the upper band". */
function superInit(st, off) { st.fill(0, off, off + 7) }
function superStep(st, off, first, second, n, third, m) {
  if (st[off] === 0) {
    st[off] = 1
    st[off + 1] = first
    st[off + 2] = second
    st[off + 3] = third
    return 0
  }
  st[off] = 0
  const [mid, band, close, prevLower, prevUpper] = [st[off + 1], st[off + 2], st[off + 3], st[off + 4], st[off + 5]]
  const lower = mid - band > prevLower || second < prevLower ? mid - band : prevLower
  const upper = mid + band < prevUpper || second > prevUpper ? mid + band : prevUpper
  const direction = first < n ? 1 : st[off + 6] === 1 ? (close > upper ? -1 : 1) : (close < lower ? 1 : -1)
  const line = direction === -1 ? lower : upper
  st[off + 4] = Number.isNaN(lower) ? 0 : lower
  st[off + 5] = Number.isNaN(upper) ? 0 : upper
  st[off + 6] = line === st[off + 5] ? 1 : 0
  return m === 0 ? line : direction
}

// ─── A LENGTH THAT CHANGES FROM BAR TO BAR ───
//
// ⭐⭐⭐ ENGINE 135, `hist-check-41` (v5, NYSE:RDDT 1D from its first bar, `n = bar_index % 5 + 1`), 692 of 692 bars each: every
// function that reads its source's past by bars answers the plain window of THIS bar's length, whatever the bars before
// asked, and `na` until the chart holds that many. ⛔ For code that runs on every bar only: what a skipped bar does to such
// a call is not captured. ⛔ A length that is `na`, below 1, not whole or past the ring stops the run by name, as a window's
// does (`vm.js`, OP.WINDOW). Inputs (value, second value, length); `m` = [kind, …].
/** two rings of n (the value, the second value): [cursor, count, …] */
const OPEN_CELLS = (n) => 2 + 2 * n
function openInit(st, off, n) { st.fill(NaN, off, off + OPEN_CELLS(n)); st[off] = 0; st[off + 1] = 0 }
/** bars back a kind reads for a length of `len`, this bar included */
const OPEN_SPAN = { back: 1, rank: 1 }
function openStep(st, off, value, second, n, len, m) {
  const [kind] = m
  const cur = st[off]
  st[off + 2 + cur] = value
  st[off + 2 + n + cur] = second
  st[off] = (cur + 1) % n
  const count = Math.min(n, st[off + 1] + 1)
  st[off + 1] = count
  const v = (q) => st[off + 2 + ((cur - q + n) % n)]
  const w = (q) => st[off + 2 + n + ((cur - q + n) % n)]
  const span = kind === 'pivot' ? second + len + 1 : len + (OPEN_SPAN[kind] || 0)
  if (!Number.isInteger(len) || len < 1 || !Number.isInteger(span) || span < 1 || span > n) {
    throw new RangeError('runtime:history-dynamic-offset — the length of a built-in was '
      + `${Number.isNaN(len) ? 'na' : len} on this bar, and it must be a whole number from 1 to ${n - 1} (Pine's history buffer)`)
  }
  if (count < span) return NaN
  if (kind === 'back') return v(len)
  const sum = (take, k = len) => { let t = 0; for (let q = 0; q < k; q += 1) t += take(q); return t }
  if (kind === 'rank') {
    let hits = 0
    for (let q = 0; q <= len; q += 1) { if (Number.isNaN(v(q))) return NaN; if (q > 0 && v(q) <= value) hits += 1 }
    return 100 * hits / len
  }
  if (kind === 'cci') {
    const mean = sum(v) / len
    const dev = sum((q) => Math.abs(v(q) - mean)) / len
    return dev === 0 ? NaN : (value - mean) / (0.015 * dev)
  }
  if (kind === 'vwma') return sum((q) => v(q) * w(q)) / sum(w)
  if (kind === 'linreg') return fittedLine(v, len, m[1])
  if (kind === 'correlation') {
    const [mv, mw] = [sum(v) / len, sum(w) / len]
    const both = Math.sqrt(sum((q) => (v(q) - mv) ** 2) * sum((q) => (w(q) - mw) ** 2))
    return both === 0 ? NaN : sum((q) => (v(q) - mv) * (w(q) - mw)) / both
  }
  // 'pivot': `second` bars on the older side, `len` on the newer; ties as `runPivotStep`
  const c = v(len)
  if (Number.isNaN(c)) return NaN
  for (let q = 0; q < span; q += 1) {
    if (q === len) continue
    const x = v(q)
    if (Number.isNaN(x)) { if (q > len) continue; return NaN }
    if (m[1] > 0 ? x > c : x < c) return NaN
    if (x === c && q < len) return NaN
  }
  return c
}

export const COND_KERNELS = Object.freeze({
  openWindow: Object.freeze({ inputs: 3, cells: OPEN_CELLS, init: openInit, step: openStep }),
  carryBack: Object.freeze({ cells: CARRY_CELLS, init: carryInit, step: carryStep }),
  runWma: Object.freeze({ cells: RING_CELLS, init: ringInit, step: runWmaStep }),
  runSwma: Object.freeze({ cells: RING_CELLS, init: ringInit, step: runSwmaStep }),
  runPercentRank: Object.freeze({ cells: RING_CELLS, init: ringInit, step: runPercentRankStep }),
  runCci: Object.freeze({ cells: RING_CELLS, init: ringInit, step: runCciStep }),
  runDev: Object.freeze({ cells: RING_CELLS, init: ringInit, step: runDevStep }),
  runCog: Object.freeze({ cells: RING_CELLS, init: ringInit, step: runCogStep }),
  runAlma: Object.freeze({ cells: RING_CELLS, init: ringInit, step: runAlmaStep }),
  runLinreg: Object.freeze({ cells: (n) => n + 1, init: linregInit, step: linregStep }),
  // `goesOn`: a later call of the same bar, in a loop, that takes the state as it stands instead of the bar's start: a pass with
  // nothing to add leaves what an earlier pass put in, and the second half of a site stepped twice follows its first
  runOrder: Object.freeze({ cells: ORDER_CELLS, init: orderInit, step: orderStep, goesOn: (st, off, value) => Number.isNaN(value) }),
  runMax: Object.freeze({ cells: () => 1, init: (st, off) => { st[off] = NaN }, step: everStep((v, w) => v > w) }),
  runMin: Object.freeze({ cells: () => 1, init: (st, off) => { st[off] = NaN }, step: everStep((v, w) => v < w) }),
  runPivot: Object.freeze({ cells: RING_CELLS, init: ringInit, step: runPivotStep }),
  runSupertrend: Object.freeze({ inputs: 3, cells: () => 7, init: superInit, step: superStep, goesOn: (st, off) => st[off] === 1 }),
})
