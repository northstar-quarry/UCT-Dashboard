/**
 * Breadth Lab math (owner 2026-12-02: Charts + Analogues become one research section).
 *
 * Pure functions over the columnar `/series` answer ({ dates, series: { key: [] } }):
 *   * MEASURES: what a condition, a regime axis or a comparison can be built from. Raw
 *     columns plus a few derived ones (S&P RSI, distance from its averages, drawdown, VIX vs
 *     its own 10-day average, net highs).
 *   * conditions → a true/false per session, then EPISODES (the first day of each run, with a
 *     gap before the next one counts), forward returns, the all-days base rate, and the
 *     path lined up on day 0.
 *
 * ⛔ COUNT SERIES ARE NOT OFFERED. Before 2026 the counts (new highs/lows, stage 2, McClellan)
 * are scaled by how many names had bar history, so a 2010 count and a 2026 count are not the
 * same measurement. The analogue engine uses shares for the same reason
 * (`api/services/breadth_analogues.py::DEEP_EXCLUDED`); the Lab follows it.
 */

export const PRICE_KEY = 'sp500_close'

export const HORIZONS = Object.freeze([
  { key: 'fwd_5d', label: '1 week', short: '5D', sessions: 5 },
  { key: 'fwd_10d', label: '2 weeks', short: '10D', sessions: 10 },
  { key: 'fwd_20d', label: '1 month', short: '20D', sessions: 20 },
  { key: 'fwd_60d', label: '3 months', short: '60D', sessions: 60 },
])

const isNum = v => typeof v === 'number' && Number.isFinite(v)

// ── derived series ──────────────────────────────────────────────────────────

export function sma(values, n) {
  const out = new Array(values.length).fill(null)
  let sum = 0
  let count = 0
  for (let i = 0; i < values.length; i += 1) {
    if (isNum(values[i])) { sum += values[i]; count += 1 }
    const j = i - n
    if (j >= 0 && isNum(values[j])) { sum -= values[j]; count -= 1 }
    if (i >= n - 1 && count === n) out[i] = sum / n
  }
  return out
}

/** Wilder's RSI. Gaps (null closes) are stepped over: the change is measured to the next close. */
export function rsi(values, n = 14) {
  const out = new Array(values.length).fill(null)
  let prev = null
  let avgUp = 0
  let avgDown = 0
  let seen = 0
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]
    if (!isNum(v)) continue
    if (prev === null) { prev = v; continue }
    const ch = v - prev
    prev = v
    const up = ch > 0 ? ch : 0
    const down = ch < 0 ? -ch : 0
    seen += 1
    if (seen <= n) {
      avgUp += up / n
      avgDown += down / n
      if (seen < n) continue
    } else {
      avgUp = (avgUp * (n - 1) + up) / n
      avgDown = (avgDown * (n - 1) + down) / n
    }
    out[i] = avgDown === 0 ? 100 : 100 - 100 / (1 + avgUp / avgDown)
  }
  return out
}

/** % above (+) or below (−) an n-day simple average. */
export function distanceFromMa(values, n) {
  const ma = sma(values, n)
  return values.map((v, i) => (isNum(v) && isNum(ma[i]) && ma[i] !== 0 ? (v / ma[i] - 1) * 100 : null))
}

/** % below the highest close so far (0 at a new high). */
export function drawdown(values) {
  let hi = null
  return values.map(v => {
    if (!isNum(v)) return null
    hi = hi === null ? v : Math.max(hi, v)
    return (v / hi - 1) * 100
  })
}

/** % change over the last n sessions. */
export function changeOver(values, n) {
  return values.map((v, i) => (i >= n && isNum(v) && isNum(values[i - n]) && values[i - n] !== 0
    ? (v / values[i - n] - 1) * 100 : null))
}

// ── the measure catalog ─────────────────────────────────────────────────────

const raw = key => ({ keys: [key], compute: s => s[key] ?? null })
const fromPrice = fn => ({ keys: [PRICE_KEY], compute: s => (s[PRICE_KEY] ? fn(s[PRICE_KEY]) : null) })

export const MEASURES = Object.freeze([
  { id: 'pct_above_20sma', label: '% above 20-day', group: 'Breadth', unit: '%', ...raw('pct_above_20sma') },
  { id: 'pct_above_50sma', label: '% above 50-day', group: 'Breadth', unit: '%', ...raw('pct_above_50sma') },
  { id: 'pct_above_200sma', label: '% above 200-day', group: 'Breadth', unit: '%', ...raw('pct_above_200sma') },
  { id: 'hi_ratio', label: '% at 52-week highs', group: 'Breadth', unit: '%', digits: 2, ...raw('hi_ratio') },
  { id: 'lo_ratio', label: '% at 52-week lows', group: 'Breadth', unit: '%', digits: 2, ...raw('lo_ratio') },
  {
    id: 'net_hi_lo', label: 'Net new highs', group: 'Breadth', unit: 'pt', digits: 2,
    keys: ['hi_ratio', 'lo_ratio'],
    compute: s => (s.hi_ratio && s.lo_ratio
      ? s.hi_ratio.map((h, i) => (isNum(h) && isNum(s.lo_ratio[i]) ? h - s.lo_ratio[i] : null)) : null),
  },
  { id: 'ratio_5day', label: '5-day up/down ratio', group: 'Breadth', unit: 'x', digits: 2, ...raw('ratio_5day') },
  { id: 'ratio_10day', label: '10-day up/down ratio', group: 'Breadth', unit: 'x', digits: 2, ...raw('ratio_10day') },
  { id: 'sp_rsi14', label: 'S&P RSI (14)', group: 'S&P 500', unit: '', ...fromPrice(v => rsi(v, 14)) },
  { id: 'sp_vs50', label: 'S&P vs its 50-day', group: 'S&P 500', unit: '%', signed: true, ...fromPrice(v => distanceFromMa(v, 50)) },
  { id: 'sp_vs200', label: 'S&P vs its 200-day', group: 'S&P 500', unit: '%', signed: true, ...fromPrice(v => distanceFromMa(v, 200)) },
  { id: 'sp_drawdown', label: 'S&P below its high', group: 'S&P 500', unit: '%', signed: true, ...fromPrice(drawdown) },
  { id: 'sp_chg21', label: 'S&P 1-month change', group: 'S&P 500', unit: '%', signed: true, ...fromPrice(v => changeOver(v, 21)) },
  { id: 'vix', label: 'VIX', group: 'Volatility & sentiment', unit: '', ...raw('vix') },
  {
    id: 'vix_vs10', label: 'VIX vs its 10-day average', group: 'Volatility & sentiment', unit: '%', signed: true,
    keys: ['vix'], compute: s => (s.vix ? distanceFromMa(s.vix, 10) : null),
  },
  { id: 'cboe_putcall', label: 'Put/call ratio', group: 'Volatility & sentiment', unit: 'x', digits: 2, ...raw('cboe_putcall') },
  { id: 'aaii_spread', label: 'AAII bull−bear spread', group: 'Volatility & sentiment', unit: 'pt', signed: true, ...raw('aaii_spread') },
  { id: 'cnn_fear_greed', label: 'CNN Fear & Greed', group: 'Volatility & sentiment', unit: '', ...raw('cnn_fear_greed') },
  { id: 'naaim', label: 'NAAIM exposure', group: 'Volatility & sentiment', unit: '', ...raw('naaim') },
])

export const MEASURE_BY_ID = Object.freeze(Object.fromEntries(MEASURES.map(m => [m.id, m])))
export const measureLabel = id => MEASURE_BY_ID[id]?.label ?? id

/** The raw columns these measures need (always with the S&P close, which returns are measured on). */
export function rawKeysFor(ids) {
  const out = new Set([PRICE_KEY])
  for (const id of ids) for (const k of MEASURE_BY_ID[id]?.keys ?? []) out.add(k)
  return [...out].sort()
}

export function computeMeasures(ids, series) {
  const out = {}
  for (const id of new Set(ids)) {
    const m = MEASURE_BY_ID[id]
    out[id] = (m && series ? m.compute(series) : null) ?? null
  }
  return out
}

export function fmtMeasure(id, v) {
  if (!isNum(v)) return '—'
  const m = MEASURE_BY_ID[id] ?? {}
  const digits = m.digits ?? (Math.abs(v) >= 100 ? 0 : 1)
  const sign = m.signed && v > 0 ? '+' : ''
  const s = `${sign}${v.toFixed(digits)}`.replace('-', '−')
  if (m.unit === '%') return `${s}%`
  if (m.unit === 'x') return s
  return s
}

// ── conditions ──────────────────────────────────────────────────────────────

export const OPS = Object.freeze([
  { id: 'above', label: 'is above' },
  { id: 'below', label: 'is below' },
  { id: 'between', label: 'is between' },
  { id: 'crossesAbove', label: 'crosses above' },
  { id: 'crossesBelow', label: 'crosses below' },
])

function test(op, v, prev, a, b) {
  if (!isNum(v) || !isNum(a)) return false
  switch (op) {
    case 'above': return v > a
    case 'below': return v < a
    case 'between': return isNum(b) && v >= Math.min(a, b) && v <= Math.max(a, b)
    case 'crossesAbove': return isNum(prev) && prev <= a && v > a
    case 'crossesBelow': return isNum(prev) && prev >= a && v < a
    default: return false
  }
}

/** One condition over its measure's values → true/false per session. */
export function conditionFlags(cond, values) {
  const n = values?.length ?? 0
  const out = new Array(n).fill(false)
  let prev = null
  for (let i = 0; i < n; i += 1) {
    const v = values[i]
    out[i] = test(cond.op, v, prev, Number(cond.value), Number(cond.value2))
    if (isNum(v)) prev = v
  }
  return out
}

/**
 * Every condition, ANDed. `within` > 0 lets each condition have been true at any point in the
 * last `within` sessions (a reset, then a trigger), measured on the day the last one fires.
 */
export function evaluate(conditions, measures, length, { within = 0 } = {}) {
  const out = new Array(length).fill(conditions.length > 0)
  for (const c of conditions) {
    const flags = conditionFlags(c, measures[c.measure] ?? [])
    let lastTrue = -Infinity
    for (let i = 0; i < length; i += 1) {
      if (flags[i]) lastTrue = i
      const ok = within > 0 ? i - lastTrue <= within : flags[i]
      out[i] = out[i] && ok
    }
  }
  return out
}

/** How often one condition holds, over the sessions its measure has a reading. */
export function shareTrue(cond, values) {
  const flags = conditionFlags(cond, values)
  let n = 0
  let t = 0
  for (let i = 0; i < flags.length; i += 1) {
    if (isNum(values[i])) { n += 1; if (flags[i]) t += 1 }
  }
  return n ? t / n : null
}

/** The first day of each run; a new one counts only `gap` sessions after the last one started. */
export function episodes(flags, gap = 20) {
  const out = []
  let last = -Infinity
  for (let i = 0; i < flags.length; i += 1) {
    if (flags[i] && i - last >= gap) { out.push(i); last = i }
  }
  return out
}

// ── what followed ───────────────────────────────────────────────────────────

/** % change n sessions after day i (null when the future is not in the data yet). */
export function forwardReturn(price, i, n) {
  const a = price?.[i]
  const b = price?.[i + n]
  return isNum(a) && isNum(b) && a !== 0 ? (b / a - 1) * 100 : null
}

/** The worst close over the next n sessions, as % from day i. */
export function worstAfter(price, i, n) {
  const a = price?.[i]
  if (!isNum(a) || !a) return null
  let worst = null
  for (let j = i + 1; j <= Math.min(i + n, price.length - 1); j += 1) {
    if (isNum(price[j])) worst = worst === null ? price[j] : Math.min(worst, price[j])
  }
  return worst === null ? null : Math.min(0, (worst / a - 1) * 100)
}

export function quantileOf(sorted, q) {
  if (!sorted.length) return null
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

export function returnStats(values) {
  const v = values.filter(isNum).sort((a, b) => a - b)
  if (!v.length) return { n: 0, median: null, shareHigher: null, worst: null, best: null, mean: null }
  return {
    n: v.length,
    median: quantileOf(v, 0.5),
    mean: v.reduce((s, x) => s + x, 0) / v.length,
    shareHigher: v.filter(x => x > 0).length / v.length,
    worst: v[0],
    best: v[v.length - 1],
  }
}

/** Every session's forward return: what "any day" did. */
export function baseRate(price, n) {
  const vals = []
  for (let i = 0; i < (price?.length ?? 0); i += 1) vals.push(forwardReturn(price, i, n))
  return returnStats(vals)
}

/**
 * Each episode's price path as % from day 0, from `pre` sessions before to `post` after, plus the
 * median and middle half per offset (over the episodes that reach that offset).
 */
export function alignedPaths(price, idxs, pre = 10, post = 60) {
  const paths = idxs.map(i => {
    const a = price[i]
    const row = []
    for (let k = -pre; k <= post; k += 1) {
      const v = price[i + k]
      row.push(isNum(a) && isNum(v) && a ? (v / a - 1) * 100 : null)
    }
    return row
  })
  const median = []
  const lo = []
  const hi = []
  const count = []
  for (let j = 0; j <= pre + post; j += 1) {
    const col = paths.map(p => p[j]).filter(isNum).sort((x, y) => x - y)
    count.push(col.length)
    median.push(col.length ? quantileOf(col, 0.5) : null)
    lo.push(col.length >= 4 ? quantileOf(col, 0.25) : null)
    hi.push(col.length >= 4 ? quantileOf(col, 0.75) : null)
  }
  return { paths, median, lo, hi, count, offsets: Array.from({ length: pre + post + 1 }, (_, j) => j - pre) }
}

/** Any measure lined up on each episode: its value at each offset (not rebased). */
export function alignedValues(values, idxs, pre = 40, post = 60) {
  return idxs.map(i => {
    const row = []
    for (let k = -pre; k <= post; k += 1) {
      const v = values?.[i + k]
      row.push(isNum(v) ? v : null)
    }
    return row
  })
}

/** Share of a measure's readings at or below v (0–1). */
export function percentileOf(values, v) {
  if (!isNum(v)) return null
  let n = 0
  let below = 0
  for (const x of values ?? []) {
    if (!isNum(x)) continue
    n += 1
    if (x <= v) below += 1
  }
  return n ? below / n : null
}

/** The last session with a reading, and its value. */
export function lastReading(values) {
  for (let i = (values?.length ?? 0) - 1; i >= 0; i -= 1) if (isNum(values[i])) return { i, v: values[i] }
  return null
}

/** Index of each date in `dates` (unknown dates dropped). */
export function indexDates(dates, wanted) {
  const at = new Map(dates.map((d, i) => [d, i]))
  return wanted.map(d => at.get(d)).filter(i => i !== undefined)
}

// ── starting points ─────────────────────────────────────────────────────────

export const PRESETS = Object.freeze([
  {
    id: 'strongOversold', label: 'Breadth strong, index oversold',
    conditions: [
      { measure: 'pct_above_50sma', op: 'above', value: 50 },
      { measure: 'sp_rsi14', op: 'below', value: 40 },
    ],
  },
  {
    id: 'washoutVix', label: 'Washout + VIX spike',
    conditions: [
      { measure: 'pct_above_20sma', op: 'below', value: 15 },
      { measure: 'vix_vs10', op: 'above', value: 25 },
    ],
  },
  {
    id: 'narrowHigh', label: 'Index near its high, breadth narrow',
    conditions: [
      { measure: 'sp_drawdown', op: 'above', value: -2 },
      { measure: 'pct_above_50sma', op: 'below', value: 50 },
    ],
  },
  {
    id: 'deepWashout', label: 'Fewer than 10% above the 50-day',
    conditions: [{ measure: 'pct_above_50sma', op: 'below', value: 10 }],
  },
])

/** "Like today": each measure within a band around its latest reading. */
export function likeTodayConditions(measures, ids = ['pct_above_50sma', 'sp_rsi14', 'vix']) {
  const out = []
  for (const id of ids) {
    const last = lastReading(measures[id])
    if (!last) continue
    const spread = id === 'vix' ? Math.max(2, last.v * 0.12) : id === 'sp_rsi14' ? 6 : 8
    const round = x => Math.round(x * 10) / 10
    out.push({ measure: id, op: 'between', value: round(last.v - spread), value2: round(last.v + spread) })
  }
  return out
}
