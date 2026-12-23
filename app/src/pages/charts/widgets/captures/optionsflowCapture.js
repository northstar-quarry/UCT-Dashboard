// The Options Flow capture, ONE builder for both doors: the prints on screen (60 at most, after the member's filters) or
// the conviction board, as they stood. The tape at a past moment cannot be asked for again, so the rows are a freeze.
import { getJson, isOffline, captureFailure } from './captureFetch'
import { readBoardOpts } from './boardOpts'

export const FLOW_FILTERS = { minPrem: 0, cp: 'all', type: 'all', dir: 'all' }
export const FLOW_ROWS = 60

// A market-wide "recent" alert row → the widget's common row model.
export function normAlert(a) {
  return {
    id: `a${a.id}`,
    ticker: (a.ticker || '').toUpperCase(),
    cp: a.cp === 'P' ? 'P' : 'C',
    strike: Number(a.strike),
    exp: a.exp,
    dte: a.dte,
    premium: Number(a.alertPremium) || 0,
    spot: Number(a.spot) || 0,
    type: (a._type || '').toUpperCase(),           // SWEEP / BLOCK / ML
    dir: (a._direction || '').toUpperCase(),        // BULL / BEAR
    grade: a.grade || '',
    moneyness: a.moneynessLabel || '',
    sector: a._sector || '',
    er: a._er === 'T',
    time: Number(a.timestamp) || null,
    _ts: (Number(a.timestamp) || 0) * 1000,
  }
}

/** The market-wide read for a lead view. */
export const flowMarketUrl = (lead) => (lead === 'sentiment' ? '/api/flow/top-conviction?limit=24'
  : `/api/live/massive/recent?limit=120&sort_by=${lead === 'biggest' ? 'premium' : 'recent'}`)

/** The prints shown: the member's filters, then newest or biggest first. */
export function flowView(rows, filters, lead) {
  const f = rows.filter(r => {
    if (filters.minPrem && r.premium < filters.minPrem) return false
    if (filters.cp !== 'all' && r.cp !== filters.cp) return false
    if (filters.type !== 'all' && r.type !== filters.type) return false
    if (filters.dir !== 'all' && r.dir !== filters.dir) return false
    return true
  })
  f.sort((a, b) => (lead === 'biggest' ? b.premium - a.premium : b._ts - a._ts))
  return f.slice(0, FLOW_ROWS)
}

const print = (r) => ({
  id: r.id, ticker: r.ticker, cp: r.cp, strike: r.strike, exp: r.exp, dte: r.dte ?? null, premium: r.premium,
  type: r.type, dir: r.dir, moneyness: r.moneyness, er: r.er, time: r.time,
})
const conviction = (it) => {
  const c = it.topContract || {}
  return {
    sym: it.sym, rank: it.rank ?? null, dir: it.dir, er: !!it.er, netPremium: it.netPremium, bullPct: it.bullPct,
    topContract: { cp: c.cp, strike: c.strike, exp: c.exp, hits: c.hits, premium: c.premium },
  }
}

/** The frozen capture. Pure: `split` is one symbol's bull and bear premium (Sentiment on a symbol). */
export function buildFlowCapture({ lead, scope, symbol, filters, view, board, split }) {
  const onBoard = lead === 'sentiment' && scope === 'market'
  return {
    lead, scope, ...(scope === 'symbol' ? { symbol } : {}), filters, asof: Date.now(),
    rows: onBoard ? board.map(conviction) : view.map(print), ...(split ? { split } : {}),
  }
}

export async function slashCapture() {
  if (isOffline()) return { ok: false, reason: 'offline' }
  const { opts } = await readBoardOpts('optionsflow')
  // One ticker's flow has its own card (`/flow NVDA`); a widget that follows a chart is the market tape here.
  const lead = opts.lead || 'tape'
  const filters = { ...FLOW_FILTERS, ...(opts.filters || {}) }
  const res = await getJson(flowMarketUrl(lead))
  if (!res.ok || !res.data || typeof res.data !== 'object') return captureFailure()
  const board = Array.isArray(res.data.items) ? res.data.items : []
  const rows = (Array.isArray(res.data.alerts) ? res.data.alerts : []).map((a) => normAlert(a))
  const payload = buildFlowCapture({ lead, scope: 'market', filters, view: flowView(rows, filters, lead), board })
  if (!payload.rows.length) {
    return { ok: false, reason: 'empty', message: rows.length ? 'No options prints match your filters right now, so nothing was added.' : 'There is no options flow yet today, so nothing was added.' }
  }
  return { ok: true, payload }
}
