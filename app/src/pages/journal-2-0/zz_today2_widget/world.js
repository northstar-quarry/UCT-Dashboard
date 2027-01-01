// A world for the throw-away tests: closes per session, rows as the price server gives them, a coin whose day begins at 0:00 UTC.
import { isTradingDay } from '../../../lib/marketClock/sessionCalendar'
import { shownSessionET, expectedLatestDailySessionET } from '../../../utils/marketSession'
import { sessionState } from '../../../lib/marketClock/marketClock'
import { todayET } from '../lib/tradingDay'
import * as N from '../../charts/widgets/portfolio/portfolioModel'
import * as M from './midModel.js'
import * as O from './oldModel.js'
export { N, M, O }
export const out = (...a) => process.stdout.write(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n')
export const ny = (day, hm) => { for (const o of ['-04:00', '-05:00']) { const d = new Date(`${day}T${hm}:00${o}`); if (d.toLocaleString('sv-SE', { timeZone: 'America/New_York' }).startsWith(`${day} ${hm}`)) return d } throw new Error('no such time') }
export const before = (d) => { do d = N.addDays(d, -1); while (!isTradingDay(d)); return d }
export const closeAt = (day) => ny(day, '16:00').getTime() / 1000
export const r2 = (v) => (v == null ? v : Math.round(v * 100) / 100)
export const typed = { id: 'm', name: 'Swing', balanceSource: 'manual', startingBalance: 10000 }
/** What the three versions say. `input` without today: the new and the middle version get the session, the old one the calendar day. */
export function books(now, input) {
  const session = shownSessionET(now.getTime()), today = todayET(now)
  const s = sessionState(now)
  const clock = { sessionClosed: !s.isOpen && !s.isPremarket && !s.isExtended, lastClosedSessionET: expectedLatestDailySessionET(now.getTime()) }
  const all = { positions: [], trades: [], options: [], prices: {}, marks: null, perf: {}, ...clock, ...input }
  return { session, today, clock, n: N.buildBook({ ...all, today: session }), m: M.buildBook({ ...all, today: session }), o: O.buildBook({ ...all, today }) }
}
/** A stock's row at `now`: `c` closes by day, `px` its price when it has traded in the session shown, else it has not traded yet. */
export function stockRow(now, c, px = null, { proven = true } = {}) {
  const S = shownSessionET(now.getTime()), st = sessionState(now), P = before(S), PP = before(P)
  const last = (day) => ({ price: c[day], change_pct: (c[day] - c[before(day)]) / c[before(day)] * 100, prev_close: c[before(day)], day_close: c[day], ext_price: null, ext_session: null, session_close_at: proven ? closeAt(day) : null, market_closed: true })
  if (st.isPremarket) return px == null ? last(P) : { price: px, change_pct: 0, prev_close: c[P], day_close: null, ext_price: px, ext_session: 'pre_market', market_session: 'pre_market' }
  if (st.isOpen) return px == null ? last(P) : { price: px, change_pct: (px - c[P]) / c[P] * 100, prev_close: c[P], day_close: px, ext_price: null, ext_session: null, market_session: 'regular' }
  void PP
  return last(S)
}
