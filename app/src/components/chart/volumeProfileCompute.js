// app/src/components/chart/volumeProfileCompute.js
//
// COVERAGE AUDIT 2026-12-06, item 9: the volume profile as a computed object, not only a canvas effect.
// Pure functions over bars ({t, o, h, l, c, v}); `StockChart.jsx::drawVolumeProfile` draws what this returns.
//
//   volumeProfile(bars, {bins, valueAreaPct})  -> {minP, maxP, step, rows, poc, vah, val, vaLow, vaHigh, hvn, lvn}
//   profileRange(bars, cfg, visible)           -> the bars a profile covers: visible / fixed (anchored) / session
//   sessionProfiles(bars, cfg)                 -> one profile per New York trading day
//
// ⛔ HVN / LVN ARE LOCAL EXTREMA of the (3-row smoothed) histogram, never "rows above / below a threshold": a
// threshold marks every row of a fat node (and none of a thin one), which is the failure to avoid.
// ⛔ VOLUME PLACEMENT IS AN APPROXIMATION, AND IS SAID: `VOLUME_PROFILE_DISCLOSURE`.

export const VOLUME_PROFILE_DISCLOSURE =
  "Each bar's volume is spread evenly across its high-to-low range. TradingView places volume using lower-timeframe bars, so a row can differ slightly from TradingView's; the point of control and value area are computed the same way."

export const DEFAULT_VALUE_AREA_PCT = 70

const finite = (x) => typeof x === 'number' && Number.isFinite(x)

/** Spread one bar's volume evenly over the rows its [low, high] range touches (a doji: its one row). */
function addBar(rows, b, minP, step, n) {
  const lo = Math.min(b.l, b.h), hi = Math.max(b.l, b.h)
  const first = Math.max(0, Math.min(n - 1, Math.floor((lo - minP) / step)))
  const last = Math.max(0, Math.min(n - 1, Math.floor((hi - minP) / step)))
  if (hi <= lo || first === last) { rows[first] += b.v; return }
  // the share of the range inside each row
  for (let i = first; i <= last; i++) {
    const a = Math.max(lo, minP + i * step), z = Math.min(hi, minP + (i + 1) * step)
    if (z > a) rows[i] += b.v * ((z - a) / (hi - lo))
  }
}

/** TradingView's value area, as its Visible Range Volume Profile draws it (measured 2026-12-06 on AMEX:SPY 1D,
 *  `vendorVolumeProfile.test.js`): from the POC, step ONE row at a time towards the larger neighbouring row (a tie
 *  steps up), and add it only while the value area stays within `pct` of the volume. TradingView's 70% area on that
 *  capture holds 66.75% of its own rows' volume: the next row would have made it 72.57%, and it was not added.
 *  ⚰️ The first cut added the larger of the next TWO rows until `pct` was reached (the CBOT Market Profile rule); on
 *  the same capture that drew rows 12..22 where TradingView draws 14..23. Returns [lowRow, highRow]. */
export function valueAreaRows(rows, poc, pct = DEFAULT_VALUE_AREA_PCT) {
  const total = rows.reduce((s, x) => s + x, 0)
  const target = total * (pct / 100)
  let lo = poc, hi = poc, inside = rows[poc]
  while (lo > 0 || hi < rows.length - 1) {
    const canUp = hi < rows.length - 1, canDn = lo > 0
    const up = canUp ? rows[hi + 1] : -Infinity, dn = canDn ? rows[lo - 1] : -Infinity
    const next = up >= dn ? up : dn
    if (inside + next > target) break
    inside += next
    if (up >= dn) hi += 1
    else lo -= 1
  }
  return [lo, hi]
}

/** Rows that are strict local maxima (HVN) / minima (LVN) of the 3-row smoothed histogram, edges excluded. */
export function volumeNodes(rows) {
  const n = rows.length
  const s = rows.map((_, i) => {
    let sum = 0, k = 0
    for (let j = i - 1; j <= i + 1; j++) if (j >= 0 && j < n) { sum += rows[j]; k++ }
    return sum / k
  })
  const hvn = [], lvn = []
  for (let i = 1; i < n - 1; i++) {
    // a plateau counts once, at its first row: strictly above the left, at least the right (and the reverse)
    if (s[i] > s[i - 1] && s[i] >= s[i + 1]) {
      let j = i; while (j + 1 < n && s[j + 1] === s[i]) j++
      if (j + 1 < n && s[j + 1] < s[i]) hvn.push(i)
    }
    if (s[i] < s[i - 1] && s[i] <= s[i + 1]) {
      let j = i; while (j + 1 < n && s[j + 1] === s[i]) j++
      if (j + 1 < n && s[j + 1] > s[i]) lvn.push(i)
    }
  }
  return { hvn, lvn }
}

/** The profile of `bars`. `null` when there is nothing to profile. */
export function volumeProfile(bars, { bins = 24, valueAreaPct = DEFAULT_VALUE_AREA_PCT, tick = null } = {}) {
  const use = (bars || []).filter((b) => b && finite(b.h) && finite(b.l) && finite(b.v) && b.v > 0)
  if (!use.length) return null
  let minP = Infinity, maxP = -Infinity
  for (const b of use) { minP = Math.min(minP, b.l, b.h); maxP = Math.max(maxP, b.l, b.h) }
  if (!(maxP > minP)) return null
  const n = Math.max(8, Math.min(200, Math.round(bins) || 24))
  // ⭐ With the symbol's tick, a row is a whole number of ticks, rounded UP, as TradingView sizes it: SPY's 94.87
  // range in 24 rows is 3.9529, and TradingView's rows are 3.96 tall, from the low (the top row ends above the high).
  const raw = (maxP - minP) / n
  const step = finite(tick) && tick > 0 ? Math.ceil(raw / tick - 1e-9) * tick : raw
  const rows = new Array(n).fill(0)
  for (const b of use) addBar(rows, b, minP, step, n)
  let poc = 0
  for (let i = 1; i < n; i++) if (rows[i] > rows[poc]) poc = i
  const [vaLow, vaHigh] = valueAreaRows(rows, poc, valueAreaPct)
  const { hvn, lvn } = volumeNodes(rows)
  const mid = (i) => minP + (i + 0.5) * step
  return {
    minP, maxP, step, rows, poc, pocPrice: mid(poc),
    vaLow, vaHigh, val: minP + vaLow * step, vah: minP + (vaHigh + 1) * step,
    hvn, lvn, hvnPrices: hvn.map(mid), lvnPrices: lvn.map(mid),
    disclosure: VOLUME_PROFILE_DISCLOSURE,
  }
}

/** The New York trading day of a bar time (ms or s since 1970, or a YYYYMMDD integer). */
function nyDay(t) {
  if (typeof t === 'number' && t >= 19000101 && t <= 29991231) return String(t)
  const ms = typeof t === 'number' ? (t < 1e12 ? t * 1000 : t) : Date.parse(t)
  if (!finite(ms)) return null
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
}

/** The bars a profile covers: `mode` 'visible' (the visible slice), 'fixed' (from `anchorTime` to the last bar:
 *  a fixed-range / anchored profile), or 'session' (the newest session's bars). */
export function profileRange(bars, cfg = {}, visible = null) {
  const all = bars || []
  const mode = cfg.mode || 'visible'
  if (mode === 'fixed' && cfg.anchorTime != null) {
    const from = all.findIndex((b) => b.t >= cfg.anchorTime)
    return from < 0 ? [] : all.slice(from)
  }
  if (mode === 'session' && all.length) {
    const day = nyDay(all[all.length - 1].t)
    return all.filter((b) => nyDay(b.t) === day)
  }
  return visible || all
}

/** One profile per New York trading day, oldest first: [{day, profile}]. */
export function sessionProfiles(bars, cfg = {}) {
  const byDay = new Map()
  for (const b of bars || []) {
    const d = nyDay(b.t)
    if (d == null) continue
    if (!byDay.has(d)) byDay.set(d, [])
    byDay.get(d).push(b)
  }
  return [...byDay.entries()].map(([day, bs]) => ({ day, profile: volumeProfile(bs, cfg) }))
}
