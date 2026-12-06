/**
 * "Streaks & records" and "Breadth regime" — the rail modules' models (owner 2026-12-02). Pure, from the daily rows
 * (newest-first; a live row may lead). NO INVENTED THRESHOLD: a record is "the lowest / highest since a date", a streak
 * is "consecutive sessions with the same sign", the regime is the session's own stored market phase.
 */

const n = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

/** 1st, 2nd, 3rd, 4th … 11th, 12th, 13th, 21st … */
export function ordinal(k) {
  const t = k % 100
  if (t >= 11 && t <= 13) return `${k}th`
  return `${k}${{ 1: 'st', 2: 'nd', 3: 'rd' }[k % 10] ?? 'th'}`
}

/** The measures a record is read on, with how a low / high reads for breadth. */
export const RECORD_MEASURES = Object.freeze([
  { key: 'pct_above_20sma', label: '% above 20-day', unit: '%', lowIs: 'loss' },
  { key: 'pct_above_50sma', label: '% above 50-day', unit: '%', lowIs: 'loss' },
  { key: 'pct_above_200sma', label: '% above 200-day', unit: '%', lowIs: 'loss' },
  { key: 'breadth_score', label: 'Health', unit: '', lowIs: 'loss' },
  { key: 'mcclellan_osc', label: 'McClellan oscillator', unit: '', lowIs: 'loss' },
  { key: 'new_52w_highs', label: 'New 52-week highs', unit: 'count', lowIs: 'loss' },
  { key: 'new_52w_lows', label: 'New 52-week lows', unit: 'count', lowIs: 'gain' },
])
/** A record shorter than this is not news. */
export const MIN_RECORD = 20
/** A streak shorter than this is not news. */
export const MIN_STREAK = 3

export const fmtFact = (m, v) => (m.unit === '%' ? `${v.toFixed(1)}%` : m.unit === 'count' ? `${Math.round(v)}` : v.toFixed(1))

/**
 * Today's value against the history: "lowest since <date>" / "highest since <date>" when at least MIN_RECORD
 * sessions sat on the other side of it; `since: null` = beyond everything loaded (`sessions` then counts them all).
 */
export function recordOf(rows, m, min = MIN_RECORD) {
  const v = n(rows[0]?.[m.key])
  if (v == null) return null
  for (const dir of ['low', 'high']) {
    let k = 0
    let since = null
    for (let i = 1; i < rows.length; i++) {
      const x = n(rows[i]?.[m.key])
      if (x == null) continue
      if (dir === 'low' ? x > v : x < v) { k++; continue }
      since = rows[i].date
      break
    }
    if (k >= min) {
      const lowIsLoss = m.lowIs === 'loss'
      const tone = dir === 'low' ? (lowIsLoss ? 'loss' : 'gain') : (lowIsLoss ? 'gain' : 'loss')
      return { kind: 'record', key: m.key, label: m.label, dir, value: v, text: fmtFact(m, v), since, sessions: k, tone }
    }
  }
  return null
}

/** Consecutive sessions (from today back) where `sideOf(row)` keeps today's side; null side ends the run. */
export function streakOf(rows, sideOf) {
  const s0 = sideOf(rows[0])
  if (s0 == null || s0 === 0) return null
  let k = 0
  for (const r of rows) {
    if (sideOf(r) === s0) k++
    else break
  }
  return { side: s0, length: k }
}

const sign = v => (v == null ? null : v > 0 ? 1 : v < 0 ? -1 : 0)

/** The streaks worth saying, each a plain sentence. */
export function streaks(rows, min = MIN_STREAK) {
  const out = []
  const ad = streakOf(rows, r => {
    const a = n(r?.advancing), d = n(r?.declining)
    return a == null || d == null ? null : sign(a - d)
  })
  if (ad && ad.length >= min) {
    out.push({
      kind: 'streak', key: 'adv_dec', length: ad.length, tone: ad.side > 0 ? 'gain' : 'loss',
      text: `${ordinal(ad.length)} straight session with more ${ad.side > 0 ? 'advancers than decliners' : 'decliners than advancers'}`,
    })
  }
  const hl = streakOf(rows, r => {
    const h = n(r?.new_52w_highs), l = n(r?.new_52w_lows)
    return h == null || l == null ? null : sign(h - l)
  })
  if (hl && hl.length >= min) {
    out.push({
      kind: 'streak', key: 'highs_lows', length: hl.length, tone: hl.side > 0 ? 'gain' : 'loss',
      text: `${ordinal(hl.length)} straight session with more new ${hl.side > 0 ? 'highs than lows' : 'lows than highs'}`,
    })
  }
  const half = streakOf(rows, r => {
    const p = n(r?.pct_above_50sma)
    return p == null ? null : p >= 50 ? 1 : -1
  })
  if (half && half.length >= min) {
    out.push({
      kind: 'streak', key: 'half_50', length: half.length, tone: half.side > 0 ? 'gain' : 'loss',
      text: `${half.side > 0 ? 'Most' : 'Fewer than half of'} stocks above their 50-day for the ${ordinal(half.length)} session`,
    })
  }
  return out
}

/** The module's list: records (longest first), then streaks (longest first), capped. */
export function breadthFacts(rows = [], { cap = 5 } = {}) {
  if (!rows.length) return []
  const records = RECORD_MEASURES.map(m => recordOf(rows, m)).filter(Boolean).sort((a, b) => b.sessions - a.sessions)
  const runs = streaks(rows).sort((a, b) => b.length - a.length)
  return [...records, ...runs].slice(0, cap)
}

// ── the regime ribbon ──────────────────────────────────────────────────────────────────────────────

/** A session's phase: the stored market phase (the Webster read first, as the header's chip reads it). */
export const phaseOf = row => row?.webster_phase ?? row?.market_phase ?? null

/** Each phase's place on the ribbon's scale, strongest up to strongest down; an unknown phase is neutral. */
const PHASE_TONE = {
  'power trend': 'up3', uptrend: 'up2', 'confirmed uptrend': 'up2', 'ftd confirmed': 'up1',
  'rally attempt': 'flat', 'uptrend under pressure': 'down1', 'under pressure': 'down1', correction: 'down2',
  'market in correction': 'down2',
}
export const phaseTone = p => PHASE_TONE[String(p ?? '').trim().toLowerCase()] ?? 'flat'

/**
 * The last `count` sessions oldest → newest as { date, phase, tone }, plus today's run ("day N") and the run before it.
 */
export function regimeModel(rows = [], count = 30) {
  const recent = rows.slice(0, count).filter(r => r?.date)
  const cells = [...recent].reverse().map(r => ({ date: r.date, phase: phaseOf(r), tone: phaseTone(phaseOf(r)), live: !!r._live }))
  const runAt = start => {
    const p = phaseOf(rows[start])
    if (p == null) return null
    let k = 0
    for (let i = start; i < rows.length && phaseOf(rows[i]) === p; i++) k++
    return { phase: p, tone: phaseTone(p), days: k }
  }
  const now = runAt(0)
  const before = now ? runAt(now.days) : null
  return { cells, now, before }
}
