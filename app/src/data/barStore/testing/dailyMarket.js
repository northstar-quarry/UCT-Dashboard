// Test-only: the daily, weekly and monthly charts of one small market as the server answers them at any moment of a Friday (LAST_DAY),
// the weekend and the Monday after it (the rails of pressSwitch `dayReturn`). Both days are a trade a minute, 09:30 to 16:00, so their
// candle is another one at every read. The answers have production's shapes, read 2026-12-30: a stock's days are dates (a week its Friday, a month
// its first day) and its open candle comes in `developing` too; an index's (INDEXES) are unix seconds (a week its Monday), with `developing`
// on the daily alone. Never imported by product code.
import { et, steady } from './quietMarket'

export const LAST_DAY = '2026-11-20', INDEXES = new Set(['SPX', 'VIX', 'RUT'])
const NEXT_DAY = '2026-11-23'
const newest = (at) => (at >= et(NEXT_DAY, 9, 31) ? NEXT_DAY : LAST_DAY)
const shift = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
const weekday = (d) => new Date(`${d}T12:00:00Z`).getUTCDay()
const DAYS = []
for (let d = shift(LAST_DAY, -1); DAYS.length < 1200; d = shift(d, -1)) if (weekday(d) % 6) DAYS.unshift(d)
const trades = (day, base, n) => steady(et(day, 9, 30), et(day, 15, 59)).map(([t], k) => [t, base + 2 * Math.sin(k / n) + k / 200])
const TRADES = { [LAST_DAY]: trades(LAST_DAY, 110, 9), [NEXT_DAY]: trades(NEXT_DAY, 113, 7) }
const old = (base) => DAYS.map((t, k) => { const o = base + Math.sin(k / 11), c = base + Math.sin((k + 1) / 11); return { t, o, h: Math.max(o, c) + 0.4, l: Math.min(o, c) - 0.4, c, v: 1e6 + k } })
const OLD = { AAA: old(10), QQ: old(110) }   // (AAA about 10, whose day never moves; every other name about 110)
const olds = (sym) => (sym === 'AAA' ? OLD.AAA : OLD.QQ)

/** An index's day is corrected twice after the close (production, 2026-12-30, SPX): half an hour after it, when the server takes its source's own row (7331.52, then
 *  7334.10), and in one of the server's later reads (7331.44 from 19:03 on). */
const corrected = (day, at) => (at >= et(day, 19, 4) ? -0.75 : at >= et(day, 16, 31) ? 1.25 : 0)
/** The candle of `day` (the newest one) as of `at` (unix s), or null before its first trade ended. */
export function dayAt(sym, at, day = newest(at)) {
  if (sym === 'AAA') return newest(at) < day ? null : { t: day, o: 10, h: 10.5, l: 9.5, c: 10.2, v: 1e6 }
  const p = TRADES[day].filter(([t]) => t + 60 <= at).map(([, x]) => x)
  const c = p[p.length - 1] + (sym === 'SPX' ? corrected(day, at) : 0)
  return p.length ? { t: day, o: p[0], h: Math.max(...p, c), l: Math.min(...p, c), c, v: 1000 * p.length } : null
}
const PERIOD = { D: (d) => d, W: (d) => shift(d, 5 - weekday(d)), M: (d) => `${d.slice(0, 7)}-01` }
/** The rows of `sym`'s D / W / M chart as of `at`, oldest first (a stock's dates). */
export function dailyRows(sym, tf, at) {
  const by = new Map()
  for (const b of [...olds(sym), dayAt(sym, at, LAST_DAY), dayAt(sym, at, NEXT_DAY)]) {
    if (!b) continue
    const t = PERIOD[tf](b.t), h = by.get(t)
    if (!h) by.set(t, { ...b, t })
    else { h.h = Math.max(h.h, b.h); h.l = Math.min(h.l, b.l); h.c = b.c; h.v += b.v }
  }
  return [...by.values()]
}
/** The newest candle of `sym`'s `tf` chart as of `at`: { o, h, l, c }. */
export const candleAt = (sym, tf, at) => { const { o, h, l, c } = dailyRows(sym, tf, at).at(-1); return { o, h, l, c } }

/** /api/bars/<sym>?tf=D|W|M at `at` (unix s). */
export function dailyAnswer(sym, tf, at) {
  const rows = dailyRows(sym, tf, at), index = INDEXES.has(sym)
  const bars = index ? rows.map((b) => ({ ...b, t: Date.parse(`${tf === 'W' ? shift(b.t, -4) : b.t}T00:00:00Z`) / 1000 })) : rows
  const day = newest(at), open = at >= et(day, 9, 31) && (tf === 'D' ? at < et(day, 16) : tf === 'W' ? day === NEXT_DAY || at < et(day, 24) : true)
  const last = bars[bars.length - 1]
  return {
    ticker: sym, tf, bars, contract: 1, grid: 'plain', session: null, cache_key: `b1:${sym}:${tf}:plain`, newest_bar_is_forming: open,
    history_from: bars[0].t, held_from: bars[0].t, verified_through: null, complete_through: null, sealed_through: null,
    ...(index
      ? { series_rev: null, history_rev: null, developing: open && tf === 'D' ? { ...last, rev: at * 1000 } : null, refreshed_at: at, refresh_state: 'fresh' }
      : { series_rev: at * 1000, history_rev: 1, developing: open ? { ...last, rev: at * 1000 - 400 } : null }),
  }
}

/** The page's own price row of a stock at `at` (hooks/livePriceStore); after the close with an after-hours price beside it. */
export function priceRowAt(sym, at) {
  const b = dayAt(sym, at), close = et(b.t, 16), prev = b.t === LAST_DAY ? olds(sym).at(-1).c : dayAt(sym, at, LAST_DAY).c, after = at >= close
  return {
    price: b.c, change: b.c - prev, change_pct: 100 * (b.c / prev - 1), volume: b.v, day_open: b.o, day_high: b.h, day_low: b.l, day_close: b.c, prev_close: prev,
    ext_price: after ? b.c + 14 : null, ext_session: after ? 'post_market' : null, observed_at: at, trade_ts: Math.min(at, close - 1) * 1000, updated_at: at,
    session_close_at: null, ...(after ? { market_closed: true } : {}),
  }
}
