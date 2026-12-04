/**
 * DEV-ONLY (Breadth demo data). The Analogues tab's two answers, computed over the
 * synthetic history in the same shapes the server serves:
 *   - `analoguesAnswer`  ↔ api/services/breadth_analogues.py::find_deep_analogues
 *   - `eventStudiesAnswer` ↔ api/services/breadth_event_studies.py::event_studies
 */
import { round } from './prng'

export const HORIZONS = [['fwd_5d', 5], ['fwd_10d', 10], ['fwd_20d', 20], ['fwd_60d', 60]]
const SUMMARY_N = 20
const EXCLUDE_RECENT = 20
const MIN_GAP = 10
const COOLDOWN = 10
const PCTILE_WINDOW = 252

const FEATURES = [
  ['pct_above_10sma', 1.0, '% above 10-day MA', null],
  ['pct_above_20sma', 1.5, '% above 20-day MA', null],
  ['pct_above_50sma', 2.0, '% above 50-day MA', null],
  ['pct_above_200sma', 2.0, '% above 200-day MA', null],
  ['ratio_5day', 1.5, '5-day up/down ratio', 'log'],
  ['ratio_10day', 1.0, '10-day up/down ratio', 'log'],
  ['hi_ratio', 1.0, '% at 52-week highs', null],
  ['lo_ratio', 1.0, '% at 52-week lows', null],
  ['ad_share_ema10', 1.5, 'Advancers share (10-day EMA)', null],
  ['stage2_share', 1.0, 'Stage 2 share', null],
  ['cboe_putcall', 0.75, 'CBOE put/call', null],
  ['vix', 1.5, 'VIX', null],
  ['aaii_spread', 0.5, 'AAII bull-bear spread', null],
  ['cnn_fear_greed', 0.5, 'CNN Fear & Greed', null],
]
const EXCLUDED = [
  ['breadth_score', 'Composite whose inputs differ between rebuilt and collected rows'],
  ['uct_exposure', "A rating, not a measurement; pre-2026 values are a model's estimate"],
  ['new_52w_highs', 'Count scaled by bars coverage before 2026; hi_ratio used instead'],
  ['new_52w_lows', 'Count scaled by bars coverage before 2026; lo_ratio used instead'],
  ['stage2_count', 'Count scaled by bars coverage before 2026; stage2_share used instead'],
  ['mcclellan_osc', 'Built from coverage-scaled counts; ad_share_ema10 used instead'],
]
const SUMMARY_KEYS = [
  'breadth_score', 'uct_exposure', 'pct_above_50sma', 'pct_above_200sma', 'vix', 'mcclellan_osc',
  'ratio_5day', 'new_52w_highs', 'new_52w_lows', 'cnn_fear_greed', 'aaii_spread', 'sp500_close',
]

const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v))

export function forwardReturns(closes, i) {
  const out = {}
  for (const [label, off] of HORIZONS) {
    if (i + off < closes.length) out[label] = round((closes[i + off] / closes[i] - 1) * 100, 2)
  }
  return out
}

export function horizonStats(vals) {
  const v = vals.filter(x => x != null)
  if (!v.length) return { n: 0, higher: 0, share_higher: null, median: null, worst: null, best: null }
  const s = [...v].sort((a, b) => a - b)
  const mid = s.length >> 1
  const median = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
  const higher = v.filter(x => x > 0).length
  return {
    n: v.length, higher, share_higher: round(higher / v.length, 4), median: round(median, 2),
    worst: round(s[0], 2), best: round(s[s.length - 1], 2),
  }
}

function baseRate(fwd) {
  const out = {}
  for (const [label] of HORIZONS) {
    const h = horizonStats(fwd.map(f => f[label] ?? null))
    out[label] = { n: h.n, share_higher: h.share_higher, median: h.median }
  }
  return out
}

function featureRows(rows) {
  const k = 2 / 11
  let ema = null
  return rows.map((r) => {
    const a = num(r.advancing)
    const d = num(r.declining)
    const share = a != null && d != null && a + d > 0 ? a / (a + d) : null
    if (share != null) ema = ema == null ? share : share * k + ema * (1 - k)
    const f = {}
    for (const [key, , , tr] of FEATURES) {
      let v = key === 'ad_share_ema10' ? ema
        : key === 'stage2_share' ? (r.universe_count ? num(r.stage2_count) / r.universe_count : null)
          : num(r[key])
      if (v != null && tr === 'log') v = Math.log(Math.max(v, 0.01))
      f[key] = v
    }
    return f
  })
}

function metricsView(row, keys) {
  const out = {}
  for (const k of SUMMARY_KEYS) if (row[k] != null) out[k] = row[k]
  for (const k of keys) if (k !== 'ad_share_ema10' && k !== 'stage2_share' && row[k] != null && !(k in out)) out[k] = row[k]
  return out
}

const prepCache = new WeakMap()
function prepared(rows) {
  if (prepCache.has(rows)) return prepCache.get(rows)
  const closes = rows.map(r => r.sp500_close)
  const fwd = rows.map((_, i) => forwardReturns(closes, i))
  const st = { closes, fwd, base: baseRate(fwd), feats: featureRows(rows) }
  prepCache.set(rows, st)
  return st
}

/** `/api/breadth-monitor/analogues` — `liveRow` set for `date=live`. */
export function analoguesAnswer(rows, { topN = 5, liveRow = null } = {}) {
  const st = prepared(rows)
  const kind = liveRow ? 'live' : 'close'
  const refRow = liveRow ?? rows[rows.length - 1]
  const refFeat = liveRow ? featureRows([...rows, liveRow])[rows.length] : st.feats[rows.length - 1]
  const refPos = liveRow ? rows.length : rows.length - 1
  const usedKeys = FEATURES.map(f => f[0]).filter(k => refFeat[k] != null)
  const means = {}
  const stds = {}
  for (const k of usedKeys) {
    const vals = st.feats.map(f => f[k]).filter(v => v != null)
    const m = vals.reduce((s, v) => s + v, 0) / vals.length
    means[k] = m
    stds[k] = Math.sqrt(vals.reduce((s, v) => s + (v - m) ** 2, 0) / vals.length) || 1
  }
  const wsum = FEATURES.filter(f => usedKeys.includes(f[0])).reduce((s, f) => s + f[1], 0)
  const scored = []
  for (let i = 0; i <= refPos - EXCLUDE_RECENT; i++) {
    let acc = 0
    let ok = true
    for (const [k, w] of FEATURES) {
      if (!usedKeys.includes(k)) continue
      const a = st.feats[i][k]
      if (a == null) { ok = false; break }
      acc += w * ((a - refFeat[k]) / stds[k]) ** 2
    }
    if (ok) scored.push([Math.sqrt(acc / wsum), i])
  }
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const picked = []
  for (const item of scored) {
    if (picked.length >= SUMMARY_N) break
    if (picked.some(p => Math.abs(p[1] - item[1]) < MIN_GAP)) continue
    picked.push(item)
  }
  const closest = picked.map(([dist, i]) => ({
    date: rows[i].date,
    similarity: round(100 * Math.exp(-dist), 1),
    distance: round(dist, 3),
    metrics_then: metricsView(rows[i], usedKeys),
    forward_returns: st.fwd[i],
    reconstructed: false,
  }))
  const horizons = {}
  for (const [label] of HORIZONS) {
    horizons[label] = { ...horizonStats(closest.map(c => c.forward_returns[label] ?? null)), base: st.base[label] }
  }
  const weights = Object.fromEntries(FEATURES.map(f => [f[0], f[1]]))
  const labels = Object.fromEntries(FEATURES.map(f => [f[0], f[2]]))
  return {
    reference_date: refRow.date,
    reference_metrics: metricsView(refRow, usedKeys),
    analogues: closest.slice(0, topN),
    top_n: topN,
    reference_kind: kind,
    closest,
    summary: { n: closest.length, horizons },
    base_rate: st.base,
    features_used: usedKeys.map(k => ({ key: k, label: labels[k], weight: weights[k], coverage: 1 })),
    features_excluded: [
      ...FEATURES.filter(f => !usedKeys.includes(f[0])).map(f => ({ key: f[0], label: f[2], reason: "Not in today's reading" })),
      ...EXCLUDED.map(([k, why]) => ({ key: k, label: k, reason: why })),
    ],
    history_start: rows[0].date,
    history_end: rows[rows.length - 1].date,
    history_sessions: rows.length,
    forward_basis: 'S&P 500 close',
    method: {
      distance: 'weighted z-scored euclidean over shared features', exclude_recent: EXCLUDE_RECENT,
      min_gap: MIN_GAP, min_feature_coverage: 0.85, min_row_weight_share: 0.7, summary_n: SUMMARY_N,
    },
  }
}

// ── event studies ─────────────────────────────────────────────────────────────────
function trailingCut(vals, window = PCTILE_WINDOW, q = 0.95, minN = 60) {
  // Sorted trailing window kept by binary insert/remove (the server's own rule).
  const out = []
  const sorted = []
  const queue = []
  const pos = (v) => { let lo = 0; let hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < v) lo = m + 1; else hi = m } return lo }
  for (const v of vals) {
    if (v != null) {
      sorted.splice(pos(v), 0, v)
      queue.push(v)
      if (queue.length > window) sorted.splice(pos(queue.shift()), 1)
    }
    const n = sorted.length
    out.push(n >= minN ? sorted[Math.min(n - 1, Math.floor(n * q))] : null)
  }
  return out
}

const between = (key, lo, hi) => (rows, _ctx, i) => {
  const v = num(rows[i][key])
  return v == null ? null : v > lo && v <= hi
}
const volShare = (row) => { const r = num(row.up_vol_ratio); return r == null || r < 0 ? null : r / (1 + r) }
const COUNT_NOTE = 'Tier thresholds are on counts; before 2026 counts are scaled by bars coverage'

const EVENTS = [
  { key: 'ftd', label: 'Follow-Through Day', family: 'thrust', basis: 'collected',
    study_note: 'Measurable only where the QQQ session change is stored',
    detect: (rows, _c, i) => (num(rows[i].qqq_day_pct) == null ? null : rows[i].is_ftd === true) },
  { key: 'zweig', label: 'Zweig Breadth Thrust', family: 'thrust', basis: 'formula', study_note: null,
    detect: (_r, c, i) => {
      const e = c.zweig
      if (e[i] == null) return null
      if (e[i] <= 0.615) return false
      for (let k = Math.max(0, i - 10); k < i; k++) if (e[k] != null && e[k] < 0.40) return true
      return false
    } },
  { key: 'vol90up', label: '90% Up Volume Day', family: 'volume', basis: 'formula', study_note: null,
    detect: (rows, _c, i) => { const s = volShare(rows[i]); return s == null ? null : s >= 0.9 } },
  { key: 'vol90dn', label: '90% Down Volume Day', family: 'volume', basis: 'formula', study_note: null,
    detect: (rows, _c, i) => { const s = volShare(rows[i]); return s == null ? null : s <= 0.1 } },
  { key: 'mcclellanHot', label: 'McClellan Overbought', family: 'oscillator', basis: 'tier', study_note: COUNT_NOTE,
    detect: between('mcclellan_osc', 80, 200) },
  { key: 'mcclellanCold', label: 'McClellan Oversold', family: 'oscillator', basis: 'tier', study_note: COUNT_NOTE,
    detect: between('mcclellan_osc', -200, -80) },
  { key: 'hvcSurge', label: 'HVC Surge', family: 'supply', basis: 'tier', study_note: COUNT_NOTE,
    detect: between('hvc_52w', 100, Infinity) },
  { key: 'atrFroth', label: 'ATR Extension Froth', family: 'supply', basis: 'tier', study_note: COUNT_NOTE,
    detect: between('atr_ext_7', 50, Infinity) },
  { key: 'lowWashout', label: 'New-Low Washout', family: 'washout', basis: 'percentile',
    study_note: `% at 52-week lows in the top 5% of the trailing ${PCTILE_WINDOW} sessions`,
    detect: (rows, c, i) => { const cut = c.cuts.lo_ratio[i]; const v = num(rows[i].lo_ratio); return cut == null || v == null ? null : v >= cut } },
  { key: 'highThrust', label: 'New-High Thrust', family: 'thrust', basis: 'percentile',
    study_note: `% at 52-week highs in the top 5% of the trailing ${PCTILE_WINDOW} sessions`,
    detect: (rows, c, i) => { const cut = c.cuts.hi_ratio[i]; const v = num(rows[i].hi_ratio); return cut == null || v == null ? null : v >= cut } },
]

/** `/api/breadth-monitor/event-studies`. */
export function eventStudiesAnswer(rows) {
  const st = prepared(rows)
  const k = 2 / 11
  let ema = null
  let seen = 0
  const zweig = rows.map((r) => {
    const a = num(r.advancing)
    const d = num(r.declining)
    if (a == null || d == null || a + d <= 0) return null
    const s = a / (a + d)
    seen += 1
    ema = ema == null ? s : s * k + ema * (1 - k)
    return seen >= 10 ? ema : null
  })
  const ctx = {
    zweig,
    cuts: { lo_ratio: trailingCut(rows.map(r => num(r.lo_ratio))), hi_ratio: trailingCut(rows.map(r => num(r.hi_ratio))) },
  }
  const events = EVENTS.map((ev) => {
    const fired = []
    let measurable = 0
    let first = null
    for (let i = 0; i < rows.length; i++) {
      const hit = ev.detect(rows, ctx, i)
      if (hit == null) continue
      measurable += 1
      if (first == null) first = rows[i].date
      if (hit) fired.push(i)
    }
    const kept = []
    for (const i of fired) if (!kept.length || i - kept[kept.length - 1] >= COOLDOWN) kept.push(i)
    const forward = {}
    for (const [label] of HORIZONS) {
      const h = horizonStats(kept.map(i => st.fwd[i][label] ?? null))
      forward[label] = { n: h.n, share_higher: h.share_higher, median: h.median }
    }
    return {
      key: ev.key, label: ev.label, family: ev.family, basis: ev.basis, study_note: ev.study_note,
      occurrences: kept.length, raw_firings: fired.length, measurable_sessions: measurable,
      measurable_from: first, last_date: kept.length ? rows[kept[kept.length - 1]].date : null,
      dates: kept.map(i => rows[i].date).slice(-60), forward,
    }
  })
  return {
    history_start: rows[0].date, history_end: rows[rows.length - 1].date, sessions: rows.length,
    cooldown: COOLDOWN, forward_basis: 'S&P 500 close', base_rate: st.base, events,
    computed_at: Date.now() / 1000,
  }
}
