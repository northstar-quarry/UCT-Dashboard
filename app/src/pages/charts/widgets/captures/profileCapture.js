// The Stock Profile capture, ONE builder for both doors. Its year-to-date figures have no as-of parameter, so a profile
// in a note is what it read that day. The payload keeps the endpoints' own field names.
import { getJson, isOffline, captureFailure } from './captureFetch'

const FUND = ['market_cap', 'next_earnings', 'float_shares', 'short_pct_float', 'inst_own_pct', 'inception', 'website', 'hq', 'ceo', 'employees']
const has = (o) => !!o && typeof o === 'object' && Object.values(o).some((v) => v != null && v !== '')

/** The peer tickers shown: never the stock itself, ten at most. */
export const peerSyms = (data, sym) => (Array.isArray(data?.peers) ? data.peers : [])
  .map((p) => (typeof p === 'string' ? p : p?.sym)).filter((s) => s && s !== sym).slice(0, 10)
export const profileHasContent = ({ stats, earnings, profile }) => has(stats) || (earnings || []).length > 0 || has(profile)

/** The frozen capture. Pure. */
export function buildProfileCapture({ sym, company, stats, earnings, profile, fund, peers }) {
  return {
    symbol: sym, ...(company ? { company } : {}), statYear: new Date().getFullYear(), asof: Date.now(),
    stats: stats || null,
    earnings: (earnings || []).map((r) => ({
      year: r.year, quarter: r.quarter, eps_actual: r.eps_actual ?? null, eps_surprise_pct: r.eps_surprise_pct ?? null,
      revenue_actual: r.revenue_actual ?? null, revenue_surprise_pct: r.revenue_surprise_pct ?? null,
    })),
    profile: profile ? { company_desc: profile.company_desc || null, run_story: profile.run_story || null } : null,
    fund: fund ? Object.fromEntries(FUND.filter((k) => fund[k] != null).map((k) => [k, fund[k]])) : null,
    peers: peers || [],
  }
}

export async function slashCapture({ symbol }) {
  if (isOffline()) return { ok: false, reason: 'offline' }
  const s = encodeURIComponent(symbol)
  const [brief, fund, peers] = await Promise.all([
    getJson(`/api/stock-brief/${s}`), getJson(`/api/fundamentals/${s}`), getJson(`/api/groups/peers?sym=${s}&n=10`)])
  if (!brief.ok || !brief.data || typeof brief.data !== 'object') return captureFailure()
  if (!profileHasContent(brief.data)) return { ok: false, reason: 'empty', message: `There is no profile for ${symbol} yet, so nothing was added.` }
  return { ok: true, payload: buildProfileCapture({ ...brief.data, sym: symbol, fund: fund.data, peers: peerSyms(peers.data, symbol) }) }
}
