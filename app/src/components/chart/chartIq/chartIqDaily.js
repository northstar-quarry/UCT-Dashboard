// app/src/components/chart/chartIq/chartIqDaily.js — the words of Chart IQ's daily loop (ROADMAP items 6 and 7).
//
// The server (api/routers/chart_iq_daily.py over the nightly v6 state table) does the arithmetic: which names sit within
// ~0.5 ATR of a live trigger (pattern pivot, key gap edge, structural S/R level; never a trendline), the stop, the size at
// the member's own risk %, and what changed overnight on the member's watchlist and positions. This file only builds the
// URLs and lays the numbers out as short lines. Facts only: no odds, no score, nothing sorted here (the server's order is
// the stop's distance, tightest first).

export const DAILY_BASE = '/api/chart-iq/daily'
export const SETUPS_LIMIT = 8
export const OVERNIGHT_LINES = 5
export const ER_NEAR_DAYS = 15        // the ER clock is shown when earnings are this close

/** GET /setups for the member's risk %. `mine` keeps only their watchlist + open positions. */
export function setupsUrl({ risk = 1, mine = false, limit = SETUPS_LIMIT } = {}) {
  const p = new URLSearchParams()
  const r = Number(risk)
  p.set('risk', String(Number.isFinite(r) && r > 0 ? r : 1))
  p.set('limit', String(limit))
  if (mine) p.set('mine', '1')
  return `${DAILY_BASE}/setups?${p.toString()}`
}

export function overnightUrl({ lines = OVERNIGHT_LINES } = {}) {
  return `${DAILY_BASE}/overnight?lines=${encodeURIComponent(String(lines))}`
}

/** A price the way a trader reads it: 2 decimals, 4 under $1. */
export function px(x) {
  const n = Number(x)
  if (x == null || !Number.isFinite(n)) return ''
  return Math.abs(n) >= 1 ? n.toFixed(2) : String(Number(n.toFixed(4)))
}

const pct = (x, d = 1) => (x == null || !Number.isFinite(Number(x)) ? '' : `${Number(x).toFixed(d)}%`)

/** One "at a trigger" row as three short strings: the trigger, the risk, the facts. */
export function setupLine(r) {
  if (!r || !r.ticker) return null
  const main = `${r.label || 'Trigger'} ${px(r.trigger)}${r.dist_pct != null ? ` (+${pct(r.dist_pct)})` : ''}`
  let risk = 'no stop under the trigger'
  if (r.stop != null && r.stop_pct != null) {
    const size = r.size_pct != null ? ` · size ${pct(r.size_pct, r.size_pct >= 10 ? 0 : 1)}${r.size_capped ? ' (cap)' : ''}` : ''
    risk = `stop ${px(r.stop)} · ${pct(r.stop_pct)}${size}${r.stop_over_atr ? ' · stop over 1 ATR' : ''}`
  }
  const facts = []
  if (r.atr_pct != null) facts.push(`ATR ${pct(r.atr_pct)}`)
  if (r.er_days != null && r.er_days >= 0 && r.er_days <= ER_NEAR_DAYS) facts.push(`ER in ${r.er_days}d`)
  if (r.stretch_pct != null) {
    const s = Number(r.stretch_pct)
    facts.push(`${pct(Math.abs(s))} ${s >= 0 ? 'over' : 'under'} 20 EMA`)
  }
  return { ticker: String(r.ticker).toUpperCase(), kind: r.kind, main, risk, facts: facts.join(' · '), heat: !!r.heat }
}

/** The overnight lines, as the server words them (at most `max`). */
export function changeLines(j, max = OVERNIGHT_LINES) {
  const lines = j && Array.isArray(j.lines) ? j.lines : []
  return lines.filter((l) => l && l.ticker && l.text).slice(0, max)
    .map((l) => ({ ticker: String(l.ticker).toUpperCase(), kind: l.kind, text: String(l.text), position: !!l.position }))
}

/** "Thu 12/04" from YYYY-MM-DD (no time zone arithmetic: the session day as named). */
export function sessionLabel(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || ''))
  if (!m) return ''
  const day = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][day]} ${m[2]}/${m[3]}`
}

