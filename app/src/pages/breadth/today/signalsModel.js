/**
 * Signals — the Today card's model (owner 2026-12-01: "We can get much more detailed with it and more
 * interesting"). Pure; `signalsModel.test.js`.
 *
 * ⛔ NO THRESHOLD OF ITS OWN, NO INVENTED NUMBER. Whether a signal fired on a session is the Event
 * Ledger's own detector (`views/breadthEvents.js` EVENT_DEFS[].detect, the ledger's one author). The
 * proximity meters read the SAME lines those detectors use: the metric's own tier boundary
 * (heatmapMetrics getTier), the published formula (Zweig, 90% volume days), the collector's FTD rules
 * (api/services/breadth_monitor.py: QQQ +1.25% on rally day 4+, up/down volume ≥ 1.3, a ≥ 3% pullback
 * in the prior 15 closes), or the window percentile the ledger cuts. Each constant below names the
 * place it mirrors. What followed past firings is the S&P 500's own close in the stored rows.
 *
 * Copy is static: one fixed definition per signal; no generated sentence.
 */
import { EVENT_DEFS, zweigEma } from '../views/breadthEvents'

// ── mirrored lines (see the header) ──
const ZWEIG_LOW = 0.40          // breadthEvents ZWEIG_LOW
const ZWEIG_HIGH = 0.615        // breadthEvents ZWEIG_HIGH
const ZWEIG_WINDOW = 10         // breadthEvents ZWEIG_WINDOW
const ZWEIG_SEED = 11           // breadthEvents: needs ZWEIG_PERIOD + 1 sessions of counts
const VOL_SHARE = 0.9           // breadthEvents VOL_SHARE
const MCC_HOT = 80              // heatmapMetrics mcclellan_osc: g3 above 80
const MCC_COLD = -80            // heatmapMetrics mcclellan_osc: r3 at −80 or lower
const HVC_TOP = 100             // heatmapMetrics hvc_52w: g3 above 100
const ATR_TOP = 50              // heatmapMetrics atr_ext_7: g3 above 50
const PCTILE = 0.95             // breadthEvents EXTREME_PCTILE
const FTD_QQQ = 1.25            // breadth_monitor.py: qqq_day_pct ≥ 1.25
const FTD_UPVOL = 1.3           // breadth_monitor.py: up_vol_ratio ≥ 1.3
const FTD_RALLY = 4             // breadth_monitor.py: rally_days ≥ 4
const FTD_DRAWDOWN = -3.0       // breadth_monitor.py: drawdown ≤ −3% over the prior 15 closes
const FTD_LOOKBACK = 15

export const HORIZONS = [5, 20]
/** Fewer firings than this and an average is not shown — the count is. */
export const MIN_N = 3

/** One fixed line per signal (sentence case). */
export const SIGNAL_DEFINITIONS = {
  ftd: 'QQQ up 1.25% or more on day 4+ of a rally, on up/down volume of 1.3 or better, after a 3% pullback',
  zweig: 'Breadth EMA from below 40% to above 61.5% within 10 sessions',
  vol90up: 'Advancing volume at 90% or more of up + down volume',
  vol90dn: 'Declining volume at 90% or more of up + down volume',
  mcclellanHot: 'McClellan oscillator above 80',
  mcclellanCold: 'McClellan oscillator at −80 or lower',
  hvcSurge: 'More than 100 high-volume closes at 52-week highs',
  atrFroth: 'More than 50 names extended over 7× their ATR',
  lowWashout: 'New 52-week lows in the top 5% of the last 90 sessions',
  highThrust: 'New 52-week highs in the top 5% of the last 90 sessions',
}

const n = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const clamp01 = v => Math.max(0, Math.min(1, v))
const fmt1 = v => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`
const pct0 = v => `${Math.round(v * 100)}%`
const pct1 = v => `${(v * 100).toFixed(1)}%`
const signedPct = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}%`

const upVolShare = row => {
  const r = n(row?.up_vol_ratio)
  return r == null || r < 0 ? null : r / (1 + r)
}

/**
 * The ledger's detector context for `rows` (newest-first). The percentile cut is taken over
 * `cutRows` — the 90-session monitor window, as the ledger cuts it — so "fired today" agrees with
 * the Event Ledger even when a longer history is scanned for past firings.
 */
export function detectorContext(rows, cutRows = rows) {
  const len = rows.length
  const asc = [...rows].reverse()
  const ascIdx = i => len - 1 - i
  const ratios = asc.map(r => {
    const a = n(r?.advancing), d = n(r?.declining)
    return a == null || d == null || a + d === 0 ? null : a / (a + d)
  })
  const zweig = zweigEma(ratios)
  const cuts = {}
  const pctileCut = (key, q) => {
    if (!(key in cuts)) {
      const vals = cutRows.map(r => n(r?.[key])).filter(v => v != null)
      cuts[key] = vals.length < 20 ? null : [...vals].sort((a, b) => a - b)[Math.floor(vals.length * q)]
    }
    return cuts[key]
  }
  const median = key => {
    const vals = cutRows.map(r => n(r?.[key])).filter(v => v != null).sort((a, b) => a - b)
    return vals.length ? vals[Math.floor(vals.length / 2)] : null
  }
  return { rows, asc, ascIdx, zweig, ratios, pctileCut, median }
}

/** Per session (newest-first index): true fired / false not / null unmeasurable. */
export function firedSeries(def, ctx) {
  return ctx.rows.map((_, i) => {
    try { const v = def.detect(ctx, i, def); return v == null ? null : !!v } catch { return null }
  })
}

/** Firings as runs: the FIRST session of each consecutive run (newest-first indices). */
export function firingStarts(fired) {
  const out = []
  for (let i = fired.length - 1; i >= 0; i--) {
    if (fired[i] === true && fired[i + 1] !== true) out.push(i)
  }
  return out.reverse()
}

/**
 * What the S&P 500 did after each firing: `{h, n, avg, higher}` per horizon, from stored closes only
 * (a live row's S&P close is the prior day's, carried). A firing too recent for a horizon is not
 * counted for it.
 */
export function forwardReturns(rows, starts, horizons = HORIZONS) {
  return horizons.map(h => {
    const rets = []
    for (const i of starts) {
      const j = i - h
      if (j < 0) continue
      const a = n(rows[i]?.sp500_close), b = n(rows[j]?.sp500_close)
      if (a == null || b == null || a === 0 || rows[j]?._live) continue
      rets.push(b / a - 1)
    }
    if (!rets.length) return { h, n: 0, avg: null, higher: 0 }
    return {
      h, n: rets.length, higher: rets.filter(r => r > 0).length,
      avg: rets.length >= MIN_N ? rets.reduce((s, r) => s + r, 0) / rets.length : null,
    }
  })
}

/** The return after one firing, for its history dot's tooltip. */
export function returnAfter(rows, i, h) {
  const j = i - h
  if (j < 0 || rows[j]?._live) return null
  const a = n(rows[i]?.sp500_close), b = n(rows[j]?.sp500_close)
  return a == null || b == null || a === 0 ? null : b / a - 1
}

// ── how close each signal is today ───────────────────────────────────────────

/** Consecutive QQQ up sessions ending today (0 when today is not up) — the collector's rally count. */
export function rallyDays(rows) {
  let k = 0
  for (const r of rows) {
    const p = n(r?.qqq_day_pct)
    if (p != null && p > 0) k++
    else break
  }
  return k
}

/** The prior FTD_LOOKBACK closes (excluding today): low vs high, in %. */
export function pullback(rows) {
  const closes = rows.slice(1, 1 + FTD_LOOKBACK).map(r => n(r?.qqq_close)).filter(v => v != null)
  if (closes.length < 4) return null
  const hi = Math.max(...closes), lo = Math.min(...closes)
  return (lo - hi) / hi * 100
}

function proximityOf(key, ctx) {
  const row = ctx.rows[0]
  switch (key) {
    case 'mcclellanHot':
    case 'mcclellanCold': {
      const v = n(row?.mcclellan_osc)
      if (v == null) return null
      const hot = key === 'mcclellanHot'
      return {
        reading: `McClellan ${fmt1(v)}`, line: hot ? 'fires above 80' : 'fires at −80 or lower',
        pct: clamp01(hot ? v / MCC_HOT : v / MCC_COLD), from: '0', to: hot ? '80' : '−80',
      }
    }
    case 'hvcSurge': {
      const v = n(row?.hvc_52w)
      return v == null ? null : { reading: `${v} high-volume closes`, line: 'fires above 100', pct: clamp01(v / HVC_TOP), from: '0', to: '100' }
    }
    case 'atrFroth': {
      const v = n(row?.atr_ext_7)
      return v == null ? null : { reading: `${v} names over 7× ATR`, line: 'fires above 50', pct: clamp01(v / ATR_TOP), from: '0', to: '50' }
    }
    case 'vol90up':
    case 'vol90dn': {
      const s = upVolShare(row)
      if (s == null) return null
      const up = key === 'vol90up'
      const share = up ? s : 1 - s
      return {
        reading: `${up ? 'Up' : 'Down'} volume ${pct0(share)} of the total`, line: 'fires at 90%',
        pct: clamp01((share - 0.5) / (VOL_SHARE - 0.5)), from: '50%', to: '90%',
      }
    }
    case 'lowWashout':
    case 'highThrust': {
      const field = key === 'lowWashout' ? 'new_52w_lows' : 'new_52w_highs'
      const v = n(row?.[field]), cut = ctx.pctileCut(field, PCTILE), mid = ctx.median(field)
      if (v == null || cut == null || mid == null) return null
      return {
        reading: `${v} new ${key === 'lowWashout' ? 'lows' : 'highs'}`, line: `fires at ${cut} or more`,
        pct: cut > mid ? clamp01((v - mid) / (cut - mid)) : 0, from: `median ${mid}`, to: String(cut),
      }
    }
    case 'zweig': {
      const a = ctx.ascIdx(0)
      const e = ctx.zweig[a]
      if (e == null) return null
      let dipIdx = null
      for (let k = a - 1; k >= Math.max(0, a - ZWEIG_WINDOW); k--) {
        if (ctx.zweig[k] != null && ctx.zweig[k] < ZWEIG_LOW) { dipIdx = k; break }
      }
      const armed = dipIdx != null
      return {
        reading: `Breadth EMA ${pct1(e)}`,
        line: armed ? `day ${a - dipIdx} of ${ZWEIG_WINDOW} to reach 61.5%` : 'needs a dip below 40% first',
        armed, day: armed ? a - dipIdx : null, armedDate: armed ? ctx.asc[dipIdx]?.date ?? null : null,
        pct: armed ? clamp01((e - ZWEIG_LOW) / (ZWEIG_HIGH - ZWEIG_LOW)) : 0,
        marker: clamp01((e - ZWEIG_LOW) / (ZWEIG_HIGH - ZWEIG_LOW)), from: '40%', to: '61.5%',
      }
    }
    case 'ftd': {
      const q = n(row?.qqq_day_pct), uv = n(row?.up_vol_ratio)
      const rd = rallyDays(ctx.rows), dd = pullback(ctx.rows)
      const steps = [
        { key: 'rally', label: 'Rally day', value: `${rd}`, need: `${FTD_RALLY}+`, met: rd >= FTD_RALLY },
        { key: 'qqq', label: 'QQQ today', value: q == null ? '—' : signedPct(q), need: `+${FTD_QQQ}%`, met: q != null && q >= FTD_QQQ },
        { key: 'vol', label: 'Up/down volume', value: uv == null ? '—' : uv.toFixed(2), need: `${FTD_UPVOL}`, met: uv != null && uv >= FTD_UPVOL },
        { key: 'pullback', label: 'Pullback, 15 days', value: dd == null ? '—' : signedPct(dd), need: `${FTD_DRAWDOWN}%`, met: dd != null && dd <= FTD_DRAWDOWN },
      ]
      const met = steps.filter(s => s.met).length
      return { reading: `${met} of 4 conditions`, line: 'all four on one session', pct: met / 4, steps }
    }
    default:
      return null
  }
}

/**
 * The card's model. `rows` newest-first (the live row may lead), possibly longer than the monitor
 * window; `windowRows` = the 90-session monitor window (the ledger's percentile basis).
 * Returns `{ fired: [...], building: [...], unavailable: [...], sessions, firstDate }`.
 */
export function signalsModel(rows = [], windowRows = rows) {
  if (!rows.length) return { fired: [], building: [], unavailable: [], sessions: 0, firstDate: null }
  const ctx = detectorContext(rows, windowRows)
  const adCoverage = ctx.ratios.filter(v => v != null).length
  const out = { fired: [], building: [], unavailable: [], sessions: rows.length, firstDate: rows[rows.length - 1]?.date ?? null }
  for (const def of EVENT_DEFS) {
    const fired = firedSeries(def, ctx)
    const measurable = fired.some(v => v != null)
    const zweigShort = def.key === 'zweig' && adCoverage < ZWEIG_SEED
    const pctileShort = def.basis === 'percentile' && ctx.pctileCut(def.pctileField, def.pctileQ) == null
    const base = { key: def.key, label: def.label, definition: SIGNAL_DEFINITIONS[def.key] ?? def.note }
    if (!measurable || zweigShort || pctileShort) {
      out.unavailable.push({ ...base, reason: zweigShort ? 'Needs 11 sessions of advance / decline counts'
        : pctileShort ? 'Needs 20 readings to rank' : 'Not measured in this window' })
      continue
    }
    const starts = firingStarts(fired)
    const history = starts.map(i => ({
      i, date: rows[i]?.date, sessionsAgo: i, ret5: returnAfter(rows, i, 5), ret20: returnAfter(rows, i, 20),
    }))
    const past = starts.filter(i => i > 0)
    const last = history.find(h => h.i > 0) ?? null
    const entry = {
      ...base, history, forward: forwardReturns(rows, past),
      lastDate: last?.date ?? null, sessionsAgo: last?.i ?? null,
      prox: proximityOf(def.key, ctx),
      firedToday: fired[0] === true, provisional: !!rows[0]?._live,
    }
    if (entry.firedToday) out.fired.push(entry)
    else out.building.push(entry)
  }
  out.building.sort((a, b) => ((b.prox?.pct ?? -1) - (a.prox?.pct ?? -1)) || ((a.sessionsAgo ?? 1e9) - (b.sessionsAgo ?? 1e9)))
  return out
}
