/**
 * DEV-ONLY (Breadth demo data). One synthetic market from 2008 to today: an S&P-like
 * index walk with recognizable regimes (2008 crash, 2009 recovery, 2011 dip, 2015-16
 * chop, 2018 Q4, the 2020 crash and V, the 2022 bear, the 2023-26 bull), and every
 * Breadth Monitor column derived from it plus noise, so the metrics move together the
 * way real breadth does.
 *
 * ⛔ EVERY NUMBER HERE IS MADE UP. The anchors are rounded shapes, not prices; nothing is
 * read from a database or an API. The demo badge says so on screen.
 *
 * Deterministic: one seeded stream, consumed in a fixed order over a fixed calendar, so
 * the same date always carries the same row whichever "today" the history ends on.
 */
import { rng, clamp, sigmoid, round, hashSeed } from './prng'
import { sessionsBetween, dowOf } from './calendar'

export const HISTORY_START = '2008-01-02'
const WARMUP_START = '2007-01-03'
const SEED = 20081126

/** [date, synthetic level, daily vol of the segment ending at this anchor]. */
const ANCHORS = [
  ['2007-01-03', 1420, 0.008], ['2007-07-19', 1550, 0.009], ['2007-08-15', 1410, 0.017],
  ['2007-10-09', 1565, 0.011], ['2008-01-22', 1310, 0.018], ['2008-05-19', 1425, 0.013],
  ['2008-07-15', 1215, 0.017], ['2008-09-19', 1255, 0.022], ['2008-11-20', 750, 0.042],
  ['2009-01-06', 935, 0.028], ['2009-03-09', 677, 0.025], ['2009-06-12', 945, 0.017],
  ['2010-04-23', 1217, 0.009], ['2010-07-02', 1022, 0.015], ['2011-04-29', 1364, 0.008],
  ['2011-10-03', 1099, 0.02], ['2012-04-02', 1419, 0.009], ['2012-11-15', 1353, 0.009],
  ['2013-05-21', 1669, 0.007], ['2013-06-24', 1573, 0.011], ['2014-09-18', 2011, 0.006],
  ['2014-10-15', 1862, 0.012], ['2015-05-21', 2131, 0.007], ['2015-08-25', 1867, 0.013],
  ['2015-11-03', 2109, 0.011], ['2016-02-11', 1829, 0.013], ['2016-08-15', 2190, 0.008],
  ['2016-11-04', 2085, 0.007], ['2018-01-26', 2873, 0.004], ['2018-02-08', 2581, 0.022],
  ['2018-09-20', 2931, 0.007], ['2018-12-24', 2351, 0.014], ['2019-07-26', 3025, 0.008],
  ['2019-10-02', 2887, 0.009], ['2020-02-19', 3386, 0.006], ['2020-03-23', 2237, 0.045],
  ['2020-06-08', 3232, 0.022], ['2020-09-23', 3237, 0.014], ['2021-09-02', 4537, 0.007],
  ['2021-10-04', 4300, 0.01], ['2021-12-31', 4766, 0.009], ['2022-06-16', 3667, 0.016],
  ['2022-08-16', 4305, 0.012], ['2022-10-12', 3577, 0.016], ['2023-02-02', 4179, 0.011],
  ['2023-03-13', 3855, 0.011], ['2023-07-31', 4589, 0.007], ['2023-10-27', 4117, 0.009],
  ['2024-07-16', 5667, 0.007], ['2024-08-05', 5186, 0.014], ['2024-12-06', 6090, 0.008],
  ['2025-02-19', 6144, 0.007], ['2025-04-08', 4983, 0.022], ['2025-07-31', 6340, 0.01],
  ['2025-10-28', 6890, 0.007], ['2026-03-27', 6480, 0.01], ['2026-07-15', 7020, 0.007],
  ['2026-11-25', 7160, 0.008], ['2027-01-29', 7390, 0.0075],
]
const LAST_ANCHOR = ANCHORS[ANCHORS.length - 1][0]

export const MA_LENGTHS = [5, 10, 20, 40, 50, 100, 150, 200]
const MA_SCALE = { 5: 0.012, 10: 0.017, 20: 0.024, 40: 0.034, 50: 0.038, 100: 0.055, 150: 0.065, 200: 0.075 }

// ── Health score (the demo's own copy of the composite) ────────────────────────────
export const SCORE_WEIGHTS = {
  pct_above_50sma: 20, ratio_5day: 15, magna: 10, hi_ratio: 10,
  cboe_putcall: 10, aaii_spread: 10, vix: 10, stage2: 10, adv_decline: 5,
}
export const SCORE_LABELS = {
  pct_above_50sma: '% above 50 SMA', ratio_5day: '5-day up/down ratio',
  magna: '13%/34d up share', hi_ratio: '52w highs / universe',
  cboe_putcall: 'CBOE equity put/call (contrarian)', aaii_spread: 'AAII spread (contrarian)',
  vix: 'VIX (inverted)', stage2: 'Stage 2 share', adv_decline: 'Advance/decline',
}
const BANDS = {
  pct_above_50sma: [20, 80], ratio_5day: [0.5, 2.0], magna: [0.2, 0.8], hi_ratio: [0, 4],
  cboe_putcall: [0.37, 0.53], aaii_spread: [30, -20], vix: [32, 12], stage2: [0.05, 0.45],
  adv_decline: [-1200, 1200],
}
const lerp = (v, lo, hi, w) => w * clamp((v - lo) / (hi - lo), 0, 1)

/** `{ total, components }` for one row — the same shape the score-components route serves. */
export function scoreBreakdown(row) {
  const inputs = {
    pct_above_50sma: row.pct_above_50sma,
    ratio_5day: row.ratio_5day,
    magna: row.magna_up != null && row.magna_down != null && row.magna_up + row.magna_down > 0
      ? row.magna_up / (row.magna_up + row.magna_down) : null,
    hi_ratio: row.hi_ratio,
    cboe_putcall: row.cboe_putcall,
    aaii_spread: row.aaii_spread,
    vix: row.vix,
    stage2: row.stage2_count != null && row.universe_count ? row.stage2_count / row.universe_count : null,
    adv_decline: row.adv_decline,
  }
  let earned = 0
  let have = 0
  const components = Object.keys(SCORE_WEIGHTS).map((key) => {
    const w = SCORE_WEIGHTS[key]
    const val = inputs[key]
    const present = val != null && Number.isFinite(val)
    const [lo, hi] = BANDS[key]
    const points = present ? round(lerp(val, lo, hi, w), 2) : 0
    if (present) { have += w; earned += points }
    return {
      key, label: SCORE_LABELS[key], weight: w, points, max_points: w, present,
      value: present ? round(val, 4) : null,
    }
  })
  const total = have >= 60 ? round((earned / have) * 100, 1) : null
  return { total, components }
}

// ── helpers ────────────────────────────────────────────────────────────────────────
function rolling(arr, n, fn) {
  const out = new Array(arr.length)
  for (let i = 0; i < arr.length; i++) out[i] = fn(arr, Math.max(0, i - n + 1), i)
  return out
}
function smaSeries(arr, n) {
  const out = new Array(arr.length)
  let sum = 0
  for (let i = 0; i < arr.length; i++) {
    sum += arr[i]
    if (i >= n) sum -= arr[i - n]
    out[i] = sum / Math.min(i + 1, n)
  }
  return out
}
function emaSeries(arr, n) {
  const k = 2 / (n + 1)
  const out = new Array(arr.length)
  let e = arr[0]
  for (let i = 0; i < arr.length; i++) { e = i === 0 ? arr[0] : arr[i] * k + e * (1 - k); out[i] = e }
  return out
}
/** Sliding-window extreme over the trailing `w` values, O(n) (monotonic deque); returns indices. */
function rollingArg(arr, w, better) {
  const out = new Array(arr.length)
  const dq = []
  let head = 0
  for (let i = 0; i < arr.length; i++) {
    while (dq.length > head && !better(arr[dq[dq.length - 1]], arr[i])) dq.pop()
    dq.push(i)
    while (dq[head] <= i - w) head++
    out[i] = dq[head]
  }
  return out
}
const sumLast = (a, k) => { let s = 0; for (let j = a.length - 1; j >= Math.max(0, a.length - k); j--) s += a[j]; return s }
const stdIn = (a, lo, hi) => {
  const n = hi - lo + 1
  if (n < 2) return 0
  let s = 0
  let s2 = 0
  for (let i = lo; i <= hi; i++) { s += a[i]; s2 += a[i] * a[i] }
  const m = s / n
  return Math.sqrt(Math.max(0, s2 / n - m * m))
}

/** An AR(1) noise stream: phi persistence, sd innovation. */
function ar(r, phi, sd) {
  let x = 0
  return () => { x = phi * x + sd * r.normal(); return x }
}

// ── the index walk ─────────────────────────────────────────────────────────────────
function indexPath(dates, r) {
  const n = dates.length
  const logP = new Array(n)
  const idxOf = (iso) => { let i = dates.findIndex(d => d >= iso); return i < 0 ? n - 1 : i }
  const cluster = ar(r, 0.97, 0.05)
  let prev = 0
  logP[0] = Math.log(ANCHORS[0][1])
  for (let a = 1; a < ANCHORS.length; a++) {
    const [iso, level, vol] = ANCHORS[a]
    const b = idxOf(iso)
    if (b <= prev) continue
    const steps = b - prev
    const la = logP[prev]
    const lb = Math.log(level)
    const w = [0]
    for (let k = 1; k <= steps; k++) w.push(w[k - 1] + vol * Math.exp(cluster()) * r.normal())
    for (let k = 1; k <= steps; k++) logP[prev + k] = la + (lb - la) * (k / steps) + w[k] - w[steps] * (k / steps)
    prev = b
  }
  for (let i = prev + 1; i < n; i++) logP[i] = logP[i - 1] + 0.0003 + 0.008 * Math.exp(cluster()) * r.normal()
  return logP.map(Math.exp)
}


// ── the history ────────────────────────────────────────────────────────────────────
const cache = new Map()

/**
 * Every session's row from 2008-01-02 through `lastDate` (ascending), plus the raw
 * daily paths other endpoints reuse (index, QQQ, VIX family).
 */
export function generateHistory(lastDate) {
  if (cache.has(lastDate)) return cache.get(lastDate)
  const end = lastDate > LAST_ANCHOR ? lastDate : LAST_ANCHOR
  const all = sessionsBetween(WARMUP_START, end)
  const n = all.length
  // One stream per series: each draws the same numbers whatever the history's length.
  const S = (name) => rng(hashSeed(`${SEED}:${name}`))
  const P = indexPath(all, S('index'))
  const r = S('daily')
  const ret = P.map((p, i) => (i === 0 ? 0 : p / P[i - 1] - 1))

  // QQQ: beta to the index plus its own drift, rescaled to end near a synthetic target.
  const qn = ar(S('qn'), 0.995, 0.004)
  const qRaw = P.map((p) => Math.exp(1.22 * Math.log(p / P[0]) + qn()))
  const ia = all.findIndex(d => d >= LAST_ANCHOR)
  const qDrift = (Math.log(630 / 48) - Math.log(qRaw[ia])) / ia
  const Q = qRaw.map((q, i) => 48 * q * Math.exp(qDrift * i))
  const qret = Q.map((q, i) => (i === 0 ? 0 : q / Q[i - 1] - 1))

  const sma = Object.fromEntries(MA_LENGTHS.map(L => [L, smaSeries(P, L)]))
  const qsma = { 10: smaSeries(Q, 10), 20: smaSeries(Q, 20), 50: smaSeries(Q, 50), 200: smaSeries(Q, 200) }
  const vol20 = rolling(ret, 20, stdIn).map(s => s * Math.sqrt(252) * 100)

  // The VIX family.
  const vixNoise = ar(S('vixNoise'), 0.9, 0.9)
  const vixRaw = P.map((p, i) => {
    const r10 = i >= 10 ? p / P[i - 10] - 1 : 0
    return 5.5 + 0.95 * vol20[i] + 40 * Math.max(0, -r10) + vixNoise()
  })
  const vix = emaSeries(vixRaw, 3).map(v => clamp(v, 9.2, 82))
  const skewN = ar(S('skewN'), 0.97, 1.6)
  const vvixN = ar(S('vvixN'), 0.9, 2.5)
  const vix9dN = ar(S('vix9dN'), 0.6, 0.6)
  const vxnN = ar(S('vxnN'), 0.95, 0.5)
  const vix3m = vix.map(v => 0.55 * v + 0.45 * 20.5 + 1.2)
  const vix6m = vix.map(v => 0.4 * v + 0.6 * 21.5 + 1.8)
  const vix9d = vix.map((v, i) => Math.max(7, v + 0.7 * (v - vix3m[i]) + vix9dN()))
  const vvix = vix.map(v => clamp(80 + 2.4 * (v - 16) + vvixN(), 62, 200))
  const skew = vix.map(v => clamp(132 + 0.6 * (18 - v) + skewN(), 110, 172))
  const vxn = vix.map(v => Math.max(10, v * 1.17 + 1.6 + vxnN()))

  // Slow breadth "tilt": narrow vs broad markets independent of the index.
  const tilt = ar(S('tilt'), 0.996, 0.035)
  const maNoise = Object.fromEntries(MA_LENGTHS.map(L => [L, ar(S(`ma${L}`), 0.93, 0.12)]))
  const fgN = ar(S('fgN'), 0.85, 3.5)
  const pcN = ar(S('pcN'), 0.5, 0.035)
  const aaiiBN = ar(S('aaiiBN'), 0.6, 4.5)
  const aaiiRN = ar(S('aaiiRN'), 0.6, 4.5)
  const naaimN = ar(S('naaimN'), 0.7, 7)
  const rspN = ar(S('rspN'), 0.99, 0.0012)
  const iwmN = ar(S('iwmN'), 0.99, 0.008)

  const rowsAll = new Array(n)
  let adCum = 0
  let emaFast = 0
  let emaSlow = 0
  const k19 = 2 / 20
  const k39 = 2 / 40
  let lastFtd = -999
  let aaii = null
  let aaiiDate = null
  let naaim = null
  let naaimDate = null
  let uctSmooth = null
  const up4s = []
  const dn4s = []
  const distSpy = []
  const distQqq = []
  const pcHist = []
  const vixHist = []
  const vxnHist = []
  let cumMax = P[0]
  const hiFirst = (a, b) => a > b        // keep the earlier index on ties for the max
  const loFirst = (a, b) => a < b
  const hi252 = rollingArg(P, 252, hiFirst)
  const lo252 = rollingArg(P, 252, loFirst)
  const hi20 = rollingArg(P, 20, hiFirst)
  const lo20 = rollingArg(P, 20, loFirst)
  const hi60i = rollingArg(P, 60, hiFirst)
  const lo60i = rollingArg(P, 60, (a, b) => a <= b)

  for (let i = 0; i < n; i++) {
    const date = all[i]
    const p = P[i]
    const v = vix[i]
    const x = ret[i] * 100
    const vf = v / 18
    const t = i / ia
    const U = Math.round(1850 + 650 * t + 25 * Math.sin(i / 90))
    const tl = tilt()

    const row = { date }
    row.universe_count = U
    row.sp500_close = round(p, 2)
    row.qqq_close = round(Q[i], 2)
    row.spy_day_pct = round(x, 2)
    row.qqq_day_pct = round(qret[i] * 100, 2)

    // MA breadth
    const pct = {}
    for (const L of MA_LENGTHS) {
      const dev = p / sma[L][i] - 1
      pct[L] = clamp(100 * sigmoid((dev / MA_SCALE[L]) * 1.05 + tl + maNoise[L]()), 1, 99)
      row[`pct_above_${L}sma`] = round(pct[L], 1)
    }
    row.pct_above_20ema = round(clamp(pct[20] + 1.5 * r.normal(), 1, 99), 1)
    const flags = (S, arr) => [10, 20, 50, 200].map(L => (arr[i] > S[L][i] ? 1 : 0))
    const sf = flags(sma, P)
    const qf = flags(qsma, Q)
    ;[10, 20, 50, 200].forEach((L, k) => { row[`spy_above_${L}sma`] = sf[k]; row[`qqq_above_${L}sma`] = qf[k] })
    row.spy_ma_stack = sf.reduce((a, b) => a + b, 0)
    row.qqq_ma_stack = qf.reduce((a, b) => a + b, 0)

    // Daily movers
    const noise = (sd) => Math.exp(sd * r.normal())
    const share = (base, power, slope, move) => clamp(base * vf ** power * Math.exp(slope * move), 0, 0.7)
    const R = (k) => (i >= k ? (p / P[i - k] - 1) * 100 : 0)
    const R5 = R(5); const R21 = R(21); const R34 = R(34); const R63 = R(63)
    row.up_4pct_today = Math.round(U * share(0.012, 1.3, 0.85, x) * noise(0.22))
    row.down_4pct_today = Math.round(U * share(0.012, 1.3, -0.85, x) * noise(0.22))
    up4s.push(row.up_4pct_today); dn4s.push(row.down_4pct_today)
    row.ratio_5day = round(sumLast(up4s, 5) / Math.max(1, sumLast(dn4s, 5)), 2)
    row.ratio_10day = round(sumLast(up4s, 10) / Math.max(1, sumLast(dn4s, 10)), 2)
    row.up_20pct_5d = Math.round(U * share(0.0025, 1.5, 0.33, R5) * noise(0.25))
    row.down_20pct_5d = Math.round(U * share(0.0025, 1.5, -0.33, R5) * noise(0.25))
    row.up_25pct_month = Math.round(U * share(0.01, 1.2, 0.17, R21) * noise(0.2))
    row.down_25pct_month = Math.round(U * share(0.01, 1.2, -0.17, R21) * noise(0.2))
    row.up_50pct_month = Math.round(U * share(0.0015, 1.5, 0.2, R21) * noise(0.25))
    row.down_50pct_month = Math.round(U * share(0.0012, 1.5, -0.2, R21) * noise(0.25))
    row.up_25pct_quarter = Math.round(U * share(0.04, 0.8, 0.085, R63) * noise(0.15))
    row.down_25pct_quarter = Math.round(U * share(0.04, 0.8, -0.085, R63) * noise(0.15))
    row.magna_up = Math.round(U * share(0.05, 0.8, 0.11, R34) * noise(0.15))
    row.magna_down = Math.round(U * share(0.05, 0.8, -0.11, R34) * noise(0.15))

    // Internals
    const advShare = sigmoid((1.45 * x) / Math.sqrt(vf) + 0.3 * tl + 0.22 * r.normal())
    const unch = Math.round(U * 0.02)
    const adv = Math.round((U - unch) * advShare)
    const dec = U - unch - adv
    row.advancing = adv
    row.declining = dec
    row.adv_decline = adv - dec
    adCum += adv - dec
    row.adv_decline_cum = adCum
    emaFast = i === 0 ? adv - dec : (adv - dec) * k19 + emaFast * (1 - k19)
    emaSlow = i === 0 ? adv - dec : (adv - dec) * k39 + emaSlow * (1 - k39)
    row.mcclellan_osc = round((emaFast - emaSlow) * 0.85, 1)
    row.up_from_open = Math.round(adv * (0.82 + 0.1 * r.uniform()))
    row.down_from_open = Math.round(dec * (0.82 + 0.1 * r.uniform()))
    row.up_on_volume = Math.round(adv * (0.35 + 0.15 * r.uniform()))
    row.down_on_volume = Math.round(dec * (0.35 + 0.15 * r.uniform()))
    row.up_vol_ratio = round(clamp(Math.exp((1.15 * x) / vf ** 0.4 + 0.3 * r.normal()), 0.05, 25), 2)

    // Highs / lows
    const hi252v = P[hi252[i]]
    const lo252v = P[lo252[i]]
    const dH = p / hi252v - 1
    const dL = p / lo252v - 1
    const p200 = pct[200] / 100
    const hiShare = clamp((0.002 + 0.075 * Math.exp(18 * dH) * p200 ** 1.5) * noise(0.25), 0, 0.3)
    const loShare = clamp((0.002 + 0.11 * Math.exp(-14 * dL) * (1 - p200) ** 1.5) * noise(0.25), 0, 0.4)
    row.new_52w_highs = Math.round(U * hiShare)
    row.new_52w_lows = Math.round(U * loShare)
    row.hi_ratio = round((row.new_52w_highs / U) * 100, 2)
    row.lo_ratio = round((row.new_52w_lows / U) * 100, 2)
    row.net_new_high_low = row.new_52w_highs - row.new_52w_lows
    const dH20 = p / P[hi20[i]] - 1
    const dL20 = p / P[lo20[i]] - 1
    row.new_20d_highs = Math.round(U * clamp((0.015 + 0.16 * Math.exp(30 * dH20)) * noise(0.2), 0, 0.5))
    row.new_20d_lows = Math.round(U * clamp((0.015 + 0.2 * Math.exp(-30 * dL20)) * noise(0.2), 0, 0.6))
    cumMax = Math.max(cumMax, p)
    row.new_ath = Math.round(row.new_52w_highs * (p / cumMax > 0.98 ? 0.45 : 0.08) * noise(0.2))
    row.near_52w_high = Math.round(U * clamp(0.05 + 0.45 * Math.exp(9 * dH) * p200, 0, 0.8) * noise(0.08))
    row.hvc_52w = Math.round(U * 0.004 * Math.exp(0.6 * x) * vf * noise(0.35))
    const dev50 = p / sma[50][i] - 1
    row.atr_ext_7 = Math.round(U * 0.006 * Math.exp(14 * dev50) * noise(0.3))
    row.stage2_count = Math.round(U * 0.8 * (pct[50] / 100) * p200 * noise(0.05))
    row.stage4_count = Math.round(U * 0.8 * (1 - pct[50] / 100) * (1 - p200) * noise(0.05))

    // Distribution days (last 25 sessions)
    distSpy.push(x < -0.2 && r.uniform() < 0.6 ? 1 : 0)
    distQqq.push(qret[i] * 100 < -0.2 && r.uniform() < 0.6 ? 1 : 0)
    row.spy_dist_days = sumLast(distSpy, 25)
    row.qqq_dist_days = sumLast(distQqq, 25)

    // Intermarket
    row.rsp_spy_ratio = round(clamp(0.385 - 0.095 * t + 0.012 * Math.sin(i / 260) + 0.01 * (pct[200] - 50) / 50 + rspN(), 0.27, 0.44), 4)
    row.iwm_qqq_ratio = round(clamp(1.45 * Math.exp(-1.3 * t) * (1 + 0.05 * (pct[200] - 50) / 50) + iwmN(), 0.2, 2), 4)
    // The server's EOD extras closes (bars.db IWM / RSP), derived from the ratios above so
    // the Charts price-pane picker has a Russell 2000 and an equal-weight line to draw.
    row.iwm_close = round(row.iwm_qqq_ratio * Q[i], 2)
    row.rsp_close = round(row.rsp_spy_ratio * (p / 10), 2)

    // Volatility
    row.vix = round(v, 2)
    row.vxn = round(vxn[i], 2)
    vixHist.push(v); vxnHist.push(vxn[i])
    row.avg_10d_vix = round(sumLast(vixHist, 10) / Math.min(10, vixHist.length), 2)
    row.avg_10d_vxn = round(sumLast(vxnHist, 10) / Math.min(10, vxnHist.length), 2)
    row.vix_term_structure = round(vix6m[i] / v, 2)

    // Sentiment
    const r20 = i >= 20 ? p / P[i - 20] - 1 : 0
    const fg = clamp(50 + 0.55 * (pct[50] - 50) + 0.9 * (18 - v) + 120 * r20 + fgN(), 1, 99)
    row.cnn_fear_greed = Math.round(fg)
    const pc = clamp(0.55 - 0.0028 * (fg - 50) + pcN(), 0.32, 0.95)
    row.cboe_putcall = round(pc, 2)
    pcHist.push(row.cboe_putcall)
    row.avg_10d_cpc = round(sumLast(pcHist, 10) / Math.min(10, pcHist.length), 3)
    const dow = dowOf(date)
    if (dow === 4 || !aaii) {
      // Thursday survey: bulls + neutral + bears = 100.0 exactly (tenths).
      let B = Math.round(clamp(37.5 + 0.28 * (fg - 50) + aaiiBN(), 14, 62) * 10)
      let Br = Math.round(clamp(31 - 0.26 * (fg - 50) + aaiiRN(), 14, 60) * 10)
      if (B + Br > 880) { const s = 880 / (B + Br); B = Math.round(B * s); Br = Math.round(Br * s) }
      aaii = { bulls: B / 10, bears: Br / 10, neutral: (1000 - B - Br) / 10, spread: (B - Br) / 10 }
      aaiiDate = date
    }
    row.aaii_bulls = aaii.bulls
    row.aaii_neutral = aaii.neutral
    row.aaii_bears = aaii.bears
    row.aaii_spread = aaii.spread
    row.aaii_survey_date = aaiiDate
    if (dow === 3 || naaim == null) {
      naaim = round(clamp(66 + 0.65 * (pct[50] - 50) + naaimN(), 5, 108), 2)
      naaimDate = date
    }
    row.naaim = naaim
    row.naaim_date = naaimDate

    // Score + rating
    row.breadth_score = scoreBreakdown(row).total
    const target = clamp((row.breadth_score ?? 50) * 1.3 - 12, 0, 130)
    uctSmooth = uctSmooth == null ? target : uctSmooth * 0.8 + target * 0.2
    row.uct_exposure = Math.round(uctSmooth / 10) * 10
    row.uct_exposure_model = date < '2026-08-22'

    // Follow-through day: 4-10 sessions after a correction low, a strong QQQ day.
    const hi60 = P[hi60i[i]]
    const lowIdx = lo60i[i]
    const dd = P[lowIdx] / hi60 - 1
    const since = i - lowIdx
    const ftd = dd <= -0.07 && since >= 4 && since <= 10 && row.qqq_day_pct >= 1.25 && i - lastFtd > 20
    row.is_ftd = ftd
    if (ftd) lastFtd = i
    const ddNow = p / hi252v - 1
    row.market_phase = i - lastFtd <= 10 && p > sma[20][i] ? 'FTD Confirmed'
      : ddNow <= -0.1 ? 'Correction'
        : p < sma[50][i] ? (row.spy_dist_days >= 5 ? 'Under Pressure' : 'Rally Attempt')
          : ddNow > -0.03 && pct[50] > 60 ? 'Power Trend' : 'Uptrend'

    rowsAll[i] = row
  }

  const first = all.indexOf(HISTORY_START)
  const lastIdx = all.lastIndexOf(all.filter(d => d <= lastDate).pop())
  const slice = (a) => a.slice(first, lastIdx + 1)
  const out = {
    dates: slice(all),
    rows: slice(rowsAll),
    paths: {
      vix: slice(vix), vix3m: slice(vix3m), vix6m: slice(vix6m), vix9d: slice(vix9d),
      vvix: slice(vvix), skew: slice(skew), vxn: slice(vxn),
    },
  }
  if (cache.size > 4) cache.clear()
  cache.set(lastDate, out)
  return out
}

/** A deterministic stand-in series for a key the demo does not model (0-100 range). */
export function genericSeries(key, n) {
  const r = rng(hashSeed(key))
  const a = ar(r, 0.98, 2.5)
  return Array.from({ length: n }, () => round(clamp(50 + a(), 0, 100), 2))
}

