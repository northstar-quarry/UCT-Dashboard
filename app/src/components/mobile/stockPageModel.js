// The stock page's numbers (top-tier audit #13): the key-stats grid, from data the product already reads.
//
//   Open, High, Low, Volume: the live price row (api/routers/live_prices.py: day_open, day_high, day_low, volume), the
//     same row the quote header and the chart's symbol strip show.
//   Avg vol, Mkt cap, P/E (fwd), 52W high / low, Next earnings: GET /api/fundamentals/{sym}, under the SAME SWR key
//     the Company panel's Overview reads (pages/charts/widgets/DockProfile.jsx `fund`), so the two share one cache entry
//     and cannot disagree.
//
// A value that is not known is "—", never a 0: a zero open or volume is a feed that has not answered yet.

import { formatNumber } from '../../lib/presentation/presentationPrimitives'
import { quoteNumber, quotePrice, quoteVolume } from '../../lib/presentation/quoteFormat'

export const FUND_KEY = (sym) => (sym ? `/api/fundamentals/${encodeURIComponent(sym)}` : null)
export const FULL_KEY = (sym) => (sym ? `/api/fundamentals-full/${encodeURIComponent(sym)}` : null)

const DASH = '—'
const pos = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)

/** "1,234.50", "0.0045" (lib/presentation/quoteFormat: the one quote formatter every phone screen writes with). */
export function fmtPrice(v) {
  const n = pos(v)
  return n == null ? DASH : quotePrice(n)
}

/** 12,345,678 -> "12.3M"; 999,999 -> "1.0M"; 950 -> "950" (quoteFormat.quoteVolume, the terminal ladder). */
export function fmtVolume(v) {
  const n = pos(quoteNumber(v))
  return n == null ? DASH : quoteVolume(n)
}

/** A forward P/E: one decimal, and "—" for none or a negative one (no forward earnings to price). */
export function fmtPe(v) {
  const n = pos(v)
  return n == null ? DASH : formatNumber(n, { decimals: 1 })
}

/** 'YYYY-MM-DD' -> "Feb 25" (this year) / "Feb 25, 2027"; read as a calendar date, never shifted by a time zone. */
export function fmtDay(iso, now = new Date()) {
  const m = typeof iso === 'string' ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null
  if (!m) return DASH
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  if (Number.isNaN(d.getTime())) return DASH
  const sameYear = +m[1] === now.getFullYear()
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC', ...(sameYear ? {} : { year: 'numeric' }) })
}

/** The grid, in reading order: [{ key, label, value }]. Always every cell, so the grid never changes shape. */
export function keyStats(live, fund, now = new Date()) {
  const q = live || {}
  const f = fund || {}
  const cap = typeof f.market_cap === 'string' && f.market_cap.trim() ? f.market_cap.trim() : DASH
  return [
    { key: 'open', label: 'Open', value: fmtPrice(q.day_open) },
    { key: 'high', label: 'High', value: fmtPrice(q.day_high) },
    { key: 'low', label: 'Low', value: fmtPrice(q.day_low) },
    { key: 'volume', label: 'Volume', value: fmtVolume(q.volume) },
    { key: 'avgVol', label: 'Avg vol', value: fmtVolume(f.avg_vol) },
    { key: 'cap', label: 'Mkt cap', value: cap },
    { key: 'pe', label: 'P/E (fwd)', value: fmtPe(f.forward_pe) },
    { key: 'hi52', label: '52W high', value: fmtPrice(f.week52_high) },
    { key: 'lo52', label: '52W low', value: fmtPrice(f.week52_low) },
    { key: 'earn', label: 'Next earnings', value: fmtDay(f.next_earnings, now) },
  ]
}
