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
import { pineGt, pineLe, pineLt } from '../pineCompare.js'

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
// A missing value (`hist-check-456`, `-457`): `FINITE_WINDOW.wma`'s `ffill`; one among the bars read leaves no answer, `ta.percentrank` apart.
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
/** …and after it, for the three that divide by a sum: [cursor, count, the last n values the call was given that WERE there] */
const SUM_CELLS = (n) => RING_CELLS(n) + 2 + n
function sumInit(st, off, n) { ringInit(st, off, n); st.fill(0, off + RING_CELLS(n), off + SUM_CELLS(n)) }
/** The sum of the last n RUNS, exactly rounded, as `ta.sma`'s is (`hist-check-119`), `na` while there are fewer. ⭐ ENGINE 152 —
 *  a missing value takes no place in it (`hist-check-457` B4 to B6); among the last n BARS it leaves no answer. */
function runsTotal(st, off, value, n) {
  const at = off + RING_CELLS(n)
  if (!Number.isNaN(value)) {
    st[at + 2 + st[at]] = value
    st[at] = (st[at] + 1) % n
    st[at + 1] = Math.min(n, st[at + 1] + 1)
  }
  return st[at + 1] < n ? NaN : exactSum(st, at + 2, at + 1 + n)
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
  // ⭐ ENGINE 152 — and a run with no value has nothing at or below it: 0 (`interpret.js::percentrankAt`)
  const held = Number.isFinite(value) || sumBarsBack(st, off, cur, bar, n + 1, n, (v) => (Number.isNaN(v) ? 0 : 1)) > 0
  return held ? 100 * hits / n : NaN
}
function runCciStep(st, off, bar, value, n) {
  const cur = ringPush(st, off, bar, value, n)
  const mean = runsTotal(st, off, value, n) / n
  const dev = sumBarsBack(st, off, cur, bar, n, n, (v) => Math.abs(v - mean)) / n
  // ⭐ ENGINE 157 — a window whose values are all the same is 0/0, and TradingView keeps the last answer (`hist-check-680` p2, p13). ⛔ Asked of the
  // values and not of `dev`: where the mean rounds, `dev` is a trace above 0 and the quotient a made-up 66.67.
  const at = off + SUM_CELLS(n)
  // ⚰️ Asked of the n BARS alone: in a block those can all hold one run's value while the n RUNS the mean is over differ, and 66.67 is then TradingView's
  // own answer (`vw-cond-builtins-v6` spy, `cci` in a block, two bars). Flat is both: the mean is the value too, to its rounding.
  if (Math.abs(mean - value) <= 1e-13 * Math.abs(value) && sumBarsBack(st, off, cur, bar, n, n, (v) => (v === value ? 0 : 1)) === 0) return st[at]
  const answer = (value - mean) / (0.015 * dev)
  if (!Number.isNaN(answer)) st[at] = answer
  return answer
}
const CCI_CELLS = (n) => SUM_CELLS(n) + 1
function cciInit(st, off, n) { sumInit(st, off, n); st[off + SUM_CELLS(n)] = NaN }

// ─── CAPTURED 2026-12-22, `hist-check-8` (v6, NYSE:RDDT 1D from its first bar), 0 misses each ───
/** `ta.dev`: the mean of the last n RUNS, the deviation over the last n BARS, a skipped one holding the last run's value. */
function runDevStep(st, off, bar, value, n) {
  const cur = ringPush(st, off, bar, value, n)
  const mean = runsTotal(st, off, value, n) / n
  return sumBarsBack(st, off, cur, bar, n, n, (v) => Math.abs(v - mean)) / n
}
/** `ta.cog`: weighted over the last n BARS, divided by the sum of the last n RUNS. */
function runCogStep(st, off, bar, value, n) {
  const cur = ringPush(st, off, bar, value, n)
  return -sumBarsBack(st, off, cur, bar, n, n, (v, q) => (q + 1) * v) / runsTotal(st, off, value, n)
}
/** `ta.alma(source, n, offset, sigma)` (`m`): `source[k]` by BARS. */
function runAlmaStep(st, off, bar, value, n, _third, m) {
  const cur = ringPush(st, off, bar, value, n)
  const back = new Float64Array(n)
  if (Number.isNaN(sumBarsBack(st, off, cur, bar, n, n, (v, q) => { back[q] = v; return v }))) return NaN
  return almaOf(back, n, m)
}
/** The Gaussian mean of `back` (newest first), `m`: offset and sigma. */
function almaOf(back, n, m) {
  const centre = m[0] * (n - 1)
  const wide = n / m[1]
  // (each weight a share of the whole first: `interpret.js::almaCol`)
  const share = new Float64Array(n)
  let norm = 0
  for (let k = 0; k < n; k += 1) { share[k] = Math.exp(-1 * Math.pow(k - centre, 2) / (2 * Math.pow(wide, 2))); norm += share[k] }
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
  if (m[0] === 'nearest' || m[0] === 'linear') return rankRead(st, list, n, m)
  return orderOf(Array.from(st.subarray(off + 2, off + 2 + n)).sort((a, b) => a - b), m[0])
}
/** the value at a percentage of a list of n that stands lowest first from `list` on */
function rankRead(st, list, n, m) {
  if (m[0] === 'nearest') return st[list + Math.max(0, Math.ceil(m[1] / 100 * n) - 1)]
  const at = n * m[1] / 100 - 0.5
  if (at <= 0) return st[list]
  if (at >= n - 1) return st[list + n - 1]
  const lo = Math.floor(at)
  const part = at - lo
  return part === 0 ? st[list + lo] : st[list + lo] * (1 - part) + st[list + lo + 1] * part
}
/** the spread, the middle or the most frequent of a sorted window */
function orderOf(s, kind) {
  const n = s.length
  if (kind === 'range') return s[n - 1] - s[0]
  if (kind === 'median') return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2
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
/** ⭐ `ta.pivothigh` / `ta.pivotlow`, n = left + right + 1, `m` = [right, 1 or -1]: the value `right` BARS back, if the call was given
 *  one there and it is the extreme of the last n values the call WAS given (fewer while there are fewer; a missing one takes no
 *  place: `hist-check-457` C1, C2). Ties as `pivotCol`: allowed on the older side, not on the newer. */
function runPivotStep(st, off, bar, value, n, _third, m) {
  if (!Number.isNaN(value)) ringPush(st, off, bar, value, n)
  const cell = (j) => off + RING_HEAD + 2 * ((st[off] - 1 - j + 2 * (n + 1)) % (n + 1))
  return pivotOf((j) => st[cell(j)], (j) => st[cell(j) + 1], Math.min(n, st[off + 1]), bar, n, m[0], m[1])
}
/** the pivot `right` bars back among `count` values, newest first: the bar each stands on, and the value */
function pivotOf(barAt, valueAt, count, bar, span, right, sign) {
  let at = 0
  while (at < count && barAt(at) !== bar - right) at += 1
  if (at === count || bar < span - 1) return NaN
  const c = valueAt(at)
  for (let j = 0; j < count; j += 1) {
    const x = valueAt(j)
    if (sign > 0 ? x > c : x < c) return NaN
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
// asked, and `na` until the chart holds that many. ⛔ A length that is `na`, below 1, not whole or past the ring stops the run
// by name, as a window's does (`vm.js`, OP.WINDOW).
// ⭐⭐⭐ ENGINE 152, `hist-check-453` / `-454` (v5, NYSE:RDDT 1D from its first bar), 693 of 693 bars in every column: in a block, with
// `n = 2 + bar_index % 5`, each built-in answers what it answers there for a fixed length, of this run's `n` (what it reads by RUNS and
// what by BARS is the list above; ⚰️ `ta.linreg` reads by bars, a skipped one holding the last run's value: the cells numbered by bar
// are a fixed length's alone). In a loop a pass works from its own input and the bars before, each holding its last pass. So a second
// call on one bar writes over the first, and nothing else has to be put back.
// Inputs (value, this bar's index, length); `m` = [kind, `ta.linreg`'s offset, or 1 / -1 for a pivot high / low]. A pivot's two
// counts come as one number, `left * PIVOT_SIDES + right` (`hist-check-457` C3, C4).
export const PIVOT_SIDES = 8192
/** ring of n runs: [cursor, count, bar_0, value_0, …] */
const RUNS_CELLS = (n) => 2 + 2 * n
function runsInit(st, off, n) { st.fill(NaN, off, off + RUNS_CELLS(n)); st[off] = 0; st[off + 1] = 0 }
/** (a missing value adds nothing to these: `ORDER_CELLS`' rule) */
const SKIPS_MISSING = new Set(['median', 'range', 'mode', 'pivot'])
function lengthInRing(len, n) {
  if (Number.isInteger(len) && len >= 1 && len < n) return
  throw new RangeError('runtime:history-dynamic-offset — the length of a built-in was '
    + `${Number.isNaN(len) ? 'na' : len} on this bar, and it must be a whole number from 1 to ${n - 1} (Pine's history buffer)`)
}
function openRunStep(st, off, value, bar, n, len, m) {
  const [kind] = m
  const right = kind === 'pivot' ? len % PIVOT_SIDES : 0
  const span = kind === 'pivot' ? (len - right) / PIVOT_SIDES + right + 1 : len
  lengthInRing(span, n)
  const at = (j) => off + 2 + 2 * ((st[off] - 1 - j + 2 * n) % n)
  if (!(SKIPS_MISSING.has(kind) && Number.isNaN(value))) {
    if (!(st[off + 1] > 0 && st[at(0)] === bar)) { st[off] = (st[off] + 1) % n; st[off + 1] = Math.min(n, st[off + 1] + 1) }
    st[at(0)] = bar
    st[at(0) + 1] = value
  }
  const count = st[off + 1]
  const run = (j) => st[at(j) + 1]
  if (kind === 'back') {
    for (let j = 0; j < count; j += 1) if (st[at(j)] <= bar - len) return run(j)
    return NaN
  }
  if (kind === 'pivot') return pivotOf((j) => st[at(j)], run, Math.min(count, span), bar, span, right, m[1])
  if (SKIPS_MISSING.has(kind)) {
    if (count < len) return NaN
    const s = Array.from({ length: len }, (_, j) => run(j)).sort((a, b) => a - b)
    return orderOf(s, kind)
  }
  // the value on each of the last `size` BARS, newest first, or null while there are fewer
  const byBars = (size, filled) => {
    const out = new Array(size)
    let j = 0
    for (let q = 0; q < size; q += 1) {
      while (j < count && st[at(j)] > bar - q) j += 1
      let k = j
      if (filled) while (k < count && !Number.isFinite(run(k))) k += 1
      if (k >= count) return null
      out[q] = run(k)
    }
    return out
  }
  if (kind === 'rank') {
    const w = byBars(len + 1)
    if (!w || !w.some((v) => !Number.isNaN(v))) return NaN
    return 100 * w.reduce((hits, v, q) => hits + (q > 0 && pineLe(v, value) ? 1 : 0), 0) / len
  }
  if (kind === 'linreg') {
    const w = byBars(len)
    return w ? fittedLine((q) => w[q], len, m[1]) : NaN
  }
  // ⭐ (`hist-check-460` B1, B4, B5) `ta.alma` over a length of its own on each bar
  if (kind === 'alma') {
    const w = byBars(len)
    return w ? almaOf(w, len, m[1]) : NaN
  }
  if (kind === 'wma') {
    let there = 0
    for (let j = 0; j < count && there < len; j += 1) if (Number.isFinite(run(j))) there += 1
    const w = Number.isFinite(value) && there >= len ? byBars(len, true) : null
    return w ? w.reduce((t, v, q) => t + (len - q) * v, 0) / (len * (len + 1) / 2) : NaN
  }
  const w = byBars(len)
  const there = []
  for (let j = 0; j < count && there.length < len; j += 1) if (!Number.isNaN(run(j))) there.push(run(j))
  if (!w || there.length < len) return NaN
  const total = exactSum(there, 0, len - 1)
  if (kind === 'cog') return -w.reduce((t, v, q) => t + (q + 1) * v, 0) / total
  const mean = total / len
  const dev = w.reduce((t, v) => t + Math.abs(v - mean), 0) / len
  return kind === 'dev' ? dev : dev === 0 ? NaN : (value - mean) / (0.015 * dev)
}
/** `ta.rising` / `ta.falling`, n of this call: the steps the call has risen (fallen) in a row, every pass a step (`EVERY_PASS`).
 *  [steps, the value before]; `m` = 1 or -1. */
function stepsInit(st, off) { st[off] = 0; st[off + 1] = NaN }
function openStepsStep(st, off, value, len, n, _third, m) {
  lengthInRing(len, n)
  const before = st[off + 1]
  // (a missing value holds the count: `interpret.js::monotoneStep`)
  if (Number.isFinite(value) && Number.isFinite(before)) st[off] = (m > 0 ? pineGt : pineLt)(value, before) ? st[off] + 1 : 0
  st[off + 1] = value
  return st[off] >= len ? 1 : 0
}

/** ⭐⭐⭐ ENGINE 152 — A PERCENTILE WHOSE LENGTH CHANGES (`hist-check-454` `Lpli`, `Lpnr`, `Bpli`, `Bpnr`, `-456` A1 to B4: 693 of 693 bars, but
 *  one early bar of a loop that jumps from 2 to 6). TradingView keeps one queue and its sorted list (`ORDER_CELLS`), every pass
 *  adding to it. A run first brings the queue to this run's n: a shorter one loses its oldest; a longer one is filled at the old
 *  end from the source's BARS, one bar further back for each, a skipped bar holding the last run's value. Then the new value
 *  goes in and the oldest comes out. Inputs (value, bar, length); `m` as `runOrder`'s.
 *  state: a ring of the runs, then [where the oldest stands, how many, runs so far], the queue, the list */
const QUEUE_CELLS = (n) => RUNS_CELLS(n) + 3 + 2 * (n + 1)
function queueInit(st, off, n) { st.fill(NaN, off, off + QUEUE_CELLS(n)); st[off] = 0; st[off + 1] = 0; st.fill(0, off + RUNS_CELLS(n), off + RUNS_CELLS(n) + 3) }
function openOrderStep(st, off, value, bar, n, len, m) {
  lengthInRing(len, n)
  const head = off + RUNS_CELLS(n)
  const queue = head + 3
  const list = queue + n + 1
  const put = (v) => {
    const size = st[head + 1]
    let at = 0
    while (at < size && !(st[list + at] >= v)) at += 1
    st.copyWithin(list + at + 1, list + at, list + size)
    st[list + at] = v
    st[head + 1] = size + 1
  }
  const dropOldest = () => {
    const v = st[queue + st[head]]
    let at = 0
    while (!(st[list + at] === v || (Number.isNaN(v) && Number.isNaN(st[list + at])))) at += 1
    st.copyWithin(list + at, list + at + 1, list + st[head + 1])
    st[head] = (st[head] + 1) % (n + 1)
    st[head + 1] -= 1
  }
  for (let j = 0; st[head + 1] < len;) {
    const back = bar - st[head + 1] - 1
    while (j < st[off + 1] && st[off + 2 + 2 * ((st[off] - 1 - j + 2 * n) % n)] > back) j += 1
    const v = j < st[off + 1] ? st[off + 3 + 2 * ((st[off] - 1 - j + 2 * n) % n)] : NaN
    st[head] = (st[head] + n) % (n + 1)
    st[queue + st[head]] = v
    put(v)
  }
  while (st[head + 1] > len) dropOldest()
  st[queue + ((st[head] + st[head + 1]) % (n + 1))] = value
  put(value)
  dropOldest()
  st[head + 2] = Math.min(n, st[head + 2] + 1)
  if (!(st[off + 1] > 0 && st[off + 2 + 2 * ((st[off] - 1 + n) % n)] === bar)) { st[off] = (st[off] + 1) % n; st[off + 1] = Math.min(n, st[off + 1] + 1) }
  st[off + 2 + 2 * ((st[off] - 1 + n) % n)] = bar
  st[off + 3 + 2 * ((st[off] - 1 + n) % n)] = value
  return st[head + 2] < len ? NaN : rankRead(st, list, len, m)
}
/** ⭐⭐ ENGINE 152 — `ta.stoch` over the highest high and the lowest low the call has: `interpret.js::stochPineScan`'s one division and
 *  what it keeps, a run at a time, every pass of a loop keeping the pass before (`hist-check-454` `Lstoch`, `-456` E5, `-457` B8, B9, C6, D1,
 *  `-458` A6, A7, A9). Inputs (source, highest, lowest). [the answer kept, Infinity where the range was flat and the source off it] */
function stochOverStep(st, off, value, high, _n, low) {
  if (high !== low && Number.isFinite(value - high - low)) st[off] = 100 * (value - low) / (high - low)
  else if (high === low && Number.isFinite(value) && value !== low) st[off] = Infinity
  return Number.isFinite(st[off]) ? st[off] : NaN
}

export const COND_KERNELS = Object.freeze({
  openOrder: Object.freeze({ inputs: 3, cells: QUEUE_CELLS, init: queueInit, step: openOrderStep }),
  stochOver: Object.freeze({ inputs: 3, cells: () => 1, init: (st, off) => { st[off] = NaN }, step: stochOverStep }),
  openRun: Object.freeze({ inputs: 3, cells: RUNS_CELLS, init: runsInit, step: openRunStep }),
  openSteps: Object.freeze({ cells: () => 2, init: stepsInit, step: openStepsStep }),
  carryBack: Object.freeze({ cells: CARRY_CELLS, init: carryInit, step: carryStep }),
  runWma: Object.freeze({ cells: RING_CELLS, init: ringInit, step: runWmaStep }),
  runSwma: Object.freeze({ cells: RING_CELLS, init: ringInit, step: runSwmaStep }),
  runPercentRank: Object.freeze({ cells: RING_CELLS, init: ringInit, step: runPercentRankStep }),
  runCci: Object.freeze({ cells: CCI_CELLS, init: cciInit, step: runCciStep }),
  runDev: Object.freeze({ cells: SUM_CELLS, init: sumInit, step: runDevStep }),
  runCog: Object.freeze({ cells: SUM_CELLS, init: sumInit, step: runCogStep }),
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
