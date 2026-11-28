// ETF look-through for the ETF panel (gap audit D5): which ETFs hold a stock, and an ETF's weight by sector and
// by country. Pure functions (no React); the Agent can reuse them.
//
//   GET /api/etf/exposure/{sym}?view=held_by   (api/routers/etf.py -> api/services/etf_exposure.py), paid
//     { status: 'ok', sym, read_at, source, check, held_by: { state, http_status, rows: [{ etf, name, weight
//       (PERCENT of the fund), shares, value }], total, cut, dropped } }
//   GET /api/etf/exposure/{sym}?view=weights
//     { status: 'ok', sym, read_at, source, check, sectors: { state, rows: [{ name, weight }], cut, dropped },
//       countries: { ...same } }
//   other answers: { status: 'off' } (ETF_EXPOSURE_ENABLED is not on: the panel says what it said before),
//     { status: 'computing' } (the server's one build is running: ask again), { status: 'failed' }.
//   a leg's state: ok | none | not_in_plan (our data plan does not include it) | not_configured | rate_limited | failed
//
// ⛔ A missing weight is never 0, a refusal is never "no ETF holds it", and a cut list says it was cut.

export const EXPOSURE_COMPUTING_POLL_MS = 3 * 1000
/** Funds listed for one stock (the server caps at 50; the panel shows this many and counts the rest). */
export const HELD_BY_SHOWN = 15
export const WEIGHTS_SHOWN = 12
export const EXPOSURE_SOURCE = 'FMP ETF data'

export const exposureUrl = (sym, view) => `/api/etf/exposure/${encodeURIComponent(sym)}?view=${view}`

const LEG_STATES = new Set(['ok', 'none', 'not_in_plan', 'not_configured', 'rate_limited', 'failed'])
const finite = (v) => (v !== null && v !== undefined && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v)) ? Number(v) : null)

/** Pure: a percent with at most two decimals, or 'n/a' (never 0 for a missing weight). */
export function percentText(v) {
  const n = finite(v)
  if (n === null) return 'n/a'
  return `${Math.round(n * 100) / 100}%`
}

function legOf(raw, rowOf) {
  const state = LEG_STATES.has(raw?.state) ? raw.state : 'failed'
  const rows = (Array.isArray(raw?.rows) ? raw.rows : []).map(rowOf).filter(Boolean)
  return {
    state: state === 'ok' && rows.length === 0 ? 'none' : state,
    rows,
    total: finite(raw?.total) ?? rows.length,
    cut: Boolean(raw?.cut),
    dropped: finite(raw?.dropped) ?? 0,
  }
}

const fundRow = (r) => {
  const etf = String(r?.etf || '').trim().toUpperCase()
  const weight = finite(r?.weight)
  if (!etf || weight === null) return null
  return { etf, name: r?.name ? String(r.name) : '', weight, value: finite(r?.value), shares: finite(r?.shares) }
}
const weightRow = (r) => {
  const name = String(r?.name || '').trim()
  const weight = finite(r?.weight)
  return name && weight !== null ? { name, weight } : null
}

/** Pure: the read's top-level state. `off` covers the switch being off and a server without the route (404). */
function topState(body, error, loading) {
  if (error) {
    if (error.status === 404) return 'off'
    if (error.status === 402) return 'locked'
    if (error.status === 401) return 'signed_out'
    return 'error'
  }
  if (loading || body === undefined) return 'loading'
  const s = body?.status
  if (s === 'off') return 'off'
  if (s === 'computing') return 'computing'
  if (s === 'ok') return 'ok'
  return 'error'
}

/** Pure: the "held by" read as a view. */
export function heldByView(body, error, loading = false) {
  const state = topState(body, error, loading)
  if (state !== 'ok') return { state, readAt: null, leg: null }
  return { state, readAt: body.read_at || null, leg: legOf(body.held_by, fundRow) }
}

/** Pure: the weights read as a view. */
export function weightsView(body, error, loading = false) {
  const state = topState(body, error, loading)
  if (state !== 'ok') return { state, readAt: null, sectors: null, countries: null }
  return { state, readAt: body.read_at || null, sectors: legOf(body.sectors, weightRow), countries: legOf(body.countries, weightRow) }
}

/** What a read or a leg that is not showing rows says: `{ kind: 'muted' | 'locked' | 'error', retry, text }`.
 *  `what` is the thing read ("Which ETFs hold NVDA"). */
export function stateWords(state, what) {
  switch (state) {
    case 'computing':
    case 'loading':
      return { kind: 'muted', retry: false, text: `${what}: reading from ${EXPOSURE_SOURCE}.` }
    case 'locked':
      return { kind: 'locked', retry: false, text: `${what} needs a paid plan.` }
    case 'signed_out':
      return { kind: 'locked', retry: false, text: `You are signed out. Sign in again to see this.` }
    case 'none':
      return { kind: 'muted', retry: false, text: `${what}: ${EXPOSURE_SOURCE} lists nothing for this ticker. That is an answer, not a failed read.` }
    case 'not_in_plan':
      return { kind: 'locked', retry: false, text: `${what} is not on our data plan. That is an answer about the source, not a failed read.` }
    case 'not_configured':
      return { kind: 'locked', retry: false, text: `${what} is not switched on for this server yet.` }
    case 'rate_limited':
      return { kind: 'error', retry: true, text: `${EXPOSURE_SOURCE} is busy, so ${lower(what)} could not be read just now. That is not the same as none.` }
    default:
      return { kind: 'error', retry: true, text: `${what} could not be read just now. That is not the same as none.` }
  }
}
const lower = (s) => (/^[A-Z][A-Z0-9]/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1))

/** Pure: the words under a list the server cut or read only in part, or ''. */
export function cutWords(leg, shown, noun) {
  if (!leg) return ''
  const parts = []
  const listed = leg.rows.length
  if (leg.total > Math.min(listed, shown)) parts.push(`Showing the ${Math.min(listed, shown)} largest of ${leg.total} ${noun} by weight.`)
  else if (leg.cut) parts.push(`The source listed more ${noun} than the server keeps; the smallest are left out.`)
  if (leg.dropped > 0) parts.push(`${leg.dropped} ${leg.dropped === 1 ? 'row' : 'rows'} without a name or a weight left out.`)
  return parts.join(' ')
}
