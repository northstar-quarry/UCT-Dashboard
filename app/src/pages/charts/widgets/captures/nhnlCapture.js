// The New Highs / Lows capture, ONE builder for both doors (the widget's Send to Journal, the Notebook's insert). A live
// event stream cannot be asked for a past moment, so the lists are a freeze. The payload keeps the endpoint's own names,
// so the widget draws a frozen answer exactly as it draws a live one.
import { getJson, isOffline, captureFailure } from './captureFetch'
import { readBoardOpts } from './boardOpts'

/** A legacy single selection (pre-tabs opts) as a one-pill descriptor. */
export function legacyDesc(opts) {
  if (opts?.etf) return { key: `etf:${opts.etf}`, label: opts.uniLabel || opts.etf, etf: opts.etf }
  if (opts?.watchlist) return { key: `wl:${opts.watchlist}`, label: opts.uniLabel || 'Watchlist', watchlist: opts.watchlist }
  if (opts?.value && opts?.scope) return { key: `cat:${opts.scope}:${opts.value}`, label: opts.uniLabel || opts.value, scope: opts.scope, value: opts.value }
  const s = opts?.scope || 'all'
  return { key: s === 'all' ? 'all' : s, label: s === 'all' ? 'UCT Universe' : s, scope: s }
}
export const nhnlUniverses = (opts) => (Array.isArray(opts?.universes) && opts.universes.length ? opts.universes : [legacyDesc(opts)])
export const nhnlActive = (opts, universes) => Math.min(Math.max(0, opts?.activeUniverse ?? 0), universes.length - 1)

export const NHNL_FILTER = 'min_price=0&min_count=1'
/** The live read for one universe. An ETF or watchlist wins and is a flat view; otherwise a group-by dimension, and a
 *  picked category inside it is a flat leaderboard of that category's stocks. */
export function nhnlUrl(cur) {
  const restrict = cur?.etf ? `&etf=${encodeURIComponent(cur.etf)}`
    : cur?.watchlist ? `&watchlist=${encodeURIComponent(cur.watchlist)}` : ''
  const scope = cur?.scope || 'all'
  const group = !restrict && scope !== 'all' ? `&group=${scope}` : ''
  const value = group && cur.value ? `&value=${encodeURIComponent(cur.value)}` : ''
  return `/api/nhnl/live?limit=150&${NHNL_FILTER}${group}${value}${restrict}`
}

const side = (rows) => (Array.isArray(rows) ? rows : []).map((r) => ({ sym: r.sym, count: r.count }))
export const nhnlHasRows = (d) => !!d && d.window !== 'closed' && ((d.highs || []).length > 0 || (d.lows || []).length > 0)

/** The frozen capture. Pure. */
export function buildNhnlCapture(data, label) {
  const highs = side(data?.highs), lows = side(data?.lows)
  return {
    label, window: data?.window || 'rth', asof: data?.asof || null,
    ...(data?.group ? { group: data.group } : {}), ...(data?.value ? { value: data.value } : {}),
    highs_total: data?.highs_total ?? highs.length, lows_total: data?.lows_total ?? lows.length, highs, lows,
  }
}

export const NHNL_CLOSED = 'New highs and lows are tracked 4 AM to 8 PM ET on trading days, so nothing was added.'

export async function slashCapture() {
  if (isOffline()) return { ok: false, reason: 'offline' }
  const { opts } = await readBoardOpts('nhnl')
  const universes = nhnlUniverses(opts)
  const cur = universes[nhnlActive(opts, universes)] || universes[0]
  const res = await getJson(nhnlUrl(cur))
  if (!res.ok || !res.data || typeof res.data !== 'object') return captureFailure()
  if (!nhnlHasRows(res.data)) {
    return { ok: false, reason: 'empty', message: res.data.window === 'closed' ? NHNL_CLOSED : 'There are no new highs or lows yet, so nothing was added.' }
  }
  return { ok: true, payload: buildNhnlCapture(res.data, cur.label) }
}
