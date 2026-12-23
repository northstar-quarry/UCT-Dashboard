// FRONT, the pure half: the market on one page. Every number is one another tool already reads; this file writes the headline and
// picks what each card shows.
import { dayText } from './ratesModel'

export const FRONT_CODE = 'FRONT'
export const BREADTH_URL = '/api/breadth-monitor?days=1'
export const PAGE_POLL_MS = 60 * 1000
/** The strip's funds, in order, with the words a member reads. */
export const STRIP_FUNDS = Object.freeze([
  ['SPY', 'S&P 500'], ['QQQ', 'Nasdaq 100'], ['IWM', 'Small caps'], ['DIA', 'Dow'], ['TLT', 'Long Treasuries'], ['GLD', 'Gold'], ['USO', 'Oil'],
])
export const FUND_SYMS = Object.freeze(STRIP_FUNDS.map(([s]) => s))

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** The page's headline from the ranked sector funds (strongest first), or null without two of them. A move under 0.05% is flat. */
export function headline(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return null
  const top = rows[0]
  const low = rows[rows.length - 1]
  const [up, down] = [rows.filter((r) => r.pct >= 0.05).length, rows.filter((r) => r.pct <= -0.05).length]
  if (!up && !down) return 'Every sector is flat'
  if (!down) return `No sector is down, and ${top.name} leads`
  if (!up) return `No sector is up, and ${low.name} is down the most`
  return `${top.name} leads and ${low.name} lags`
}

/** What the breadth record's newest day says: `{ day, words }`, or null. A count that is missing is left out, never 0. */
export function breadthLine(body) {
  const r = Array.isArray(body?.rows) ? body.rows[0] : null
  const day = r && /^\d{4}-\d{2}-\d{2}/.test(String(r.date || '')) ? String(r.date).slice(0, 10) : null
  if (!day) return null
  const [up, down, over] = [num(r.advancing), num(r.declining), num(r.pct_above_50sma)]
  const n = (v) => Math.round(v).toLocaleString('en-US')
  const said = []
  if (up !== null && down !== null) said.push(`${n(up)} stocks rose and ${n(down)} fell on ${dayText(day)}.`)
  if (over !== null) said.push(`${Math.round(over)}% of the stocks UCT tracks are above their 50-day average.`)
  return said.length ? { day, words: said.join(' ') } : null
}

/** The best and worst themes together, best first: `n` of each, with no theme twice. */
export function themeEnds(board, n = 4) {
  return [...board.leaders.slice(0, n), ...board.laggards.slice(0, n).reverse()]
}

/** The parts of the report day still to come at an Eastern minute of the day. A morning report whose result has not been recorded
 *  yet is late, not next; an evening one can land until 8 PM. */
export function partsAhead(view, minute) {
  if (view.dayKind !== 'today') return ['bmo', 'amc', 'tbd']
  return minute < 9 * 60 + 30 ? ['bmo', 'amc', 'tbd'] : minute < 20 * 60 ? ['amc', 'tbd'] : []
}

/** The biggest companies still to report on the day: `{ rows, more }`. A company with no known size comes last. */
export function biggestReports(view, minute, n = 5) {
  const all = partsAhead(view, minute).flatMap((p) => view.groups[p] || []).filter((r) => !r.reported).sort((a, b) => (b.capB ?? -1) - (a.capB ?? -1) || a.sym.localeCompare(b.sym))
  return { rows: all.slice(0, n), more: Math.max(0, all.length - n) }
}

/** Options money in billions or millions, signed: "+$1.3B". */
export function moneyShort(v) {
  const a = Math.abs(v)
  const [d, unit] = a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : [1e3, 'K']
  return `${v > 0 ? '+' : v < 0 ? '-' : ''}$${(a / d).toFixed(a / d >= 100 ? 0 : 1)}${unit}`
}
