// TABLE's "Test it", the pure half: what the server's study of a table says, in words and rows.
//   POST /api/research/table-test {spec}        { key, state, done, answer?, built_at?, reason? }
//   GET  /api/research/table-test/{key}         the same, while it is worked out
// ⛔ A RATE THE SERVER WITHHELD (`few`) IS SAID AS THAT, NEVER 0. ⛔ A RECORD, NOT A FORECAST.
import { dayWords } from './seriesLineModel'

export const TEST_URL = '/api/research/table-test'
export const TEST_POLL_MS = 3000
export const HORIZON_WORDS = Object.freeze({ 5: '1 week', 21: '1 month', 63: '3 months' })
const PHASE_WORDS = Object.freeze({ correction: 'In a correction', after_low: 'First 3 months after a low', uptrend: 'Later in an uptrend' })

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const fin = (v) => typeof v === 'number' && Number.isFinite(v)
/** One decimal with its sign; what rounds to nothing is 0.0, never +0.0 or -0.0. */
const signed = (v) => (Math.abs(v) < 0.05 ? '0.0' : `${v > 0 ? '+' : ''}${v.toFixed(1)}`)
export const pct = (v) => (fin(v) ? `${signed(v)}%` : '—')
export const share = (v) => (fin(v) ? `${Math.round(v)}%` : '—')
export const points = (v) => (fin(v) ? `${signed(v)} pts` : '—')
export const signOf = (v) => (!fin(v) || Math.abs(v) < 0.05 ? null : v > 0 ? 'up' : 'down')
export const count = (n) => Number(n || 0).toLocaleString('en-US')

/** The rules of a table: what a test depends on. A changed column or order is the same test. */
export const testSpecOf = (table) => ({
  filters: table.filters, ...(isObj(table.rest?.logic) ? { logic: table.rest.logic } : {}), ...(isObj(table.rest?.rank) ? { rank: table.rest.rank } : {}),
})

/** An answer in the shape this panel reads, or null. */
export function readTest(answer) {
  if (!isObj(answer) || !Array.isArray(answer.horizons) || !Array.isArray(answer.all)) return null
  const n = answer.horizons.length
  const rows = (list, name) => (Array.isArray(list) ? list : []).filter((r) => isObj(r) && Array.isArray(r.h) && r.h.length === n)
    .map((r) => ({ key: String(name(r)), label: name(r), signals: r.signals, h: r.h }))
  return {
    ...answer,
    years: rows(answer.years, (r) => String(r.year)),
    phases: rows(answer.phases, (r) => PHASE_WORDS[r.phase] || r.phase),
    recent: (Array.isArray(answer.recent) ? answer.recent : []).filter((r) => isObj(r) && Array.isArray(r.h)),
    notes: (Array.isArray(answer.notes) ? answer.notes : []).filter((x) => typeof x === 'string'),
  }
}

/** The answer in one or two sentences, for the horizon picked. */
export function headline(t, at) {
  if (!t.signals) return `No stock joined this table in the ${count(t.weeks)} weeks checked since ${dayWords(t.first)}.`
  const span = `Since ${dayWords(t.first)}, ${count(t.stocks)} ${t.stocks === 1 ? 'stock' : 'stocks'} joined this table ${count(t.signals)} ${t.signals === 1 ? 'time' : 'times'}.`
  const h = t.all[at]
  const later = HORIZON_WORDS[t.horizons[at]]
  if (!h || h.few) return `${span} Too few of them have a result after ${later} to say how they did (${count(h?.n)}, and it takes ${t.floor}).`
  const than = Math.abs(h.edge) < 0.05 ? 'about the same as the average stock on the same day'
    : `${Math.abs(h.edge).toFixed(1)} points ${h.edge > 0 ? 'better' : 'worse'} than the average stock on the same day`
  return `${span} ${later} later they were ${h.avg >= 0 ? 'up' : 'down'} ${Math.abs(h.avg).toFixed(1)}% on average, ${than}. ${share(h.up)} of them rose.`
}
