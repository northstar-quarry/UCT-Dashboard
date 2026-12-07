// ⭐ THE EXTENDED-SESSION RULE, CLIENT SIDE (2026-11-25, the live follow-up to #2781).
//
// An intraday bar of a US-listed name exists only inside its ET trading day's extended session, [04:00, extended
// close): 20:00, or 17:00 on a half day. The server refuses a bar outside it at the serve path, the live gate and the
// developing row, but a client that already HOLDS one (a live 20:00 bar from before the fix, a row read into
// IndexedDB) keeps it forever, because a delta answer never deletes a bar. So the store's ingest drops it too.
//
// ONE RULE, TWO LANGUAGES: this mirrors `api/services/extended_session.py` (`applies` / `inside`), and both are pinned
// to one case list (`tests/fixtures/session_clamp_cases.json`, read by `extendedSession.test.js` and by
// `tests/test_bars_live_session_clamp.py`). Change one, change the other and the case list.
//
// ⭐ ONE CALENDAR TOO: holidays and half days come from `lib/marketClock/sessionCalendar.js`, the bundle's compiled
// copy of the server's market_calendar.json (2000 to its horizon), so a day the server calls closed is closed here
// (review of #2793; nyseCalendar.js covered fewer years). A breadth pseudo-ticker is exempt like on the server, once
// the breadth registry has loaded (`breadthRecord`). ⚠️ BEFORE the registry loads a breadth series is judged by name
// like an equity, so a breadth row outside 04:00-20:00 ET (none exists today: breadth intraday runs inside the regular
// session) would be dropped from that load; the next load after the registry arrives keeps it.
import { etDateOf, etOffsetSec } from '../../components/chart/barTime'
import { closeTime } from '../../lib/marketClock/sessionCalendar.js'
import { breadthRecord } from '../../hooks/useBreadthSymbols'

const NON_SESSION_MARKS = [':', '=', '^', '/']
const NON_US_SUFFIXES = new Set([
  'TO', 'V', 'CN', 'NE', 'L', 'IL', 'AS', 'BR', 'PA', 'DE', 'F', 'MI', 'MC', 'LS', 'SW', 'VI', 'ST', 'OL', 'CO',
  'HE', 'IR', 'WA', 'IS', 'AT', 'HK', 'SS', 'SZ', 'T', 'KS', 'KQ', 'TW', 'TWO', 'SI', 'KL', 'BK', 'JK', 'NS', 'BO',
  'AX', 'NZ', 'SA', 'MX', 'BA', 'SN', 'JO', 'TA', 'SR', 'QA',
])
const CRYPTO_NAMES = new Set(['BTC', 'ETH'])
// ⭐ (2026-12-06, production, a Sunday) A CURRENCY PAIR IS NEVER CLAMPED. `BTCUSD`, `ETHUSD` ... (lib/cryptoPairs `PAIR_SHAPE`,
// repeated here so the store does not import SWR) trade around the clock; judged as a stock, every weekend and overnight
// one-minute bar the server sent was dropped at ingest, and the chart showed only the candles formed since it opened.
// By shape: the store ingests before the page learns what the server admits. A stock ticker of that shape loses
// nothing, because the server never serves one a bar outside its session (`extended_session.applies`: `is_pair`).
const PAIR_SHAPE = /^[A-Z0-9]{1,20}USD$/

/** Is `sym` a US-listed name the NYSE extended session governs? (mirror of `extended_session.applies`) */
export function sessionClampApplies(sym) {
  const tk = String(sym || '').trim().toUpperCase()
  if (!tk) return false
  if (NON_SESSION_MARKS.some((m) => tk.includes(m))) return false
  const dot = tk.lastIndexOf('.')
  if (dot >= 0 && NON_US_SUFFIXES.has(tk.slice(dot + 1))) return false
  if (CRYPTO_NAMES.has(tk) || tk.includes('-USD') || PAIR_SHAPE.test(tk)) return false
  try { if (breadthRecord(tk)) return false } catch { /* unknown: judged by name */ }
  return true
}

// ⭐ (2026-11-29, F7: profile run 46281086703, a cold deep ingest: 43-80 ms in `ingestRows`) ONE ET DAY'S WINDOW, KEPT.
// "Inside" was read per UTC hour (`close !== null && etMinuteOfDay(hourStart) >= 240 && hourStart < close + 4 h`, one
// Map entry per hour, a Date, an ISO date and a close per new hour). Every session boundary (04:00 ET, close + 4 h) is a
// whole ET hour, so for one ET date it is exactly `_wOpen <= sec < _wEnd`, every second, and a series walks its bars in
// time order: each bar after a day's first pays two compares. Railed to the second against the per-hour read
// (extendedSession.window.test.js).
// A DST change needs no case of its own: US changes happen at 02:00 ET on a Sunday, a day with no session, so a window
// built across one answers "out" for every second of it, as the per-hour read does (railed second by minute on both
// 2026 changes, extendedSession.window.test.js).
let _wLo = NaN, _wHi = NaN, _wOpen = NaN, _wEnd = NaN
function _keepWindow(s) {
  const e = etOffsetSec(s)
  const lo = Math.floor((s + e) / 86400) * 86400 - e   // the ET date's midnight, as a unix second
  const close = closeTime(etDateOf(lo))              // null on a weekend or an exchange holiday (server: close_time)
  _wOpen = lo + 4 * 3600                              // (a closed day: `_wEnd` is -Infinity, nothing is inside)
  _wEnd = close === null ? -Infinity : close.getTime() / 1000 + 4 * 3600
  _wLo = lo; _wHi = lo + 86400
}

/** Does unix second `sec` lie inside its ET trading day's extended session? (mirror of `extended_session.inside`) */
export function inExtendedSession(sec) {
  const n = Number(sec)
  if (n >= _wLo && n < _wHi) return n >= _wOpen && n < _wEnd
  if (!Number.isFinite(n)) return true
  _keepWindow(Math.floor(n))                          // always holds `n`: [the ET date's midnight, + 24 h)
  return n >= _wOpen && n < _wEnd
}

/** `rows` ({t: unix seconds, ...}) without the ones outside the session, for a name the session governs. The SAME
 *  array when nothing is dropped. */
export function clampToExtendedSession(rows, sym) {
  if (!Array.isArray(rows) || rows.length === 0 || !sessionClampApplies(sym)) return rows
  let out = null
  for (let i = 0; i < rows.length; i++) {
    const keep = inExtendedSession(rows[i].t)
    if (!keep && out === null) out = rows.slice(0, i)
    else if (keep && out !== null) out.push(rows[i])
  }
  return out === null ? rows : out
}
