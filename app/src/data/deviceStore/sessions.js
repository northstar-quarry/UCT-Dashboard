// app/src/data/deviceStore/sessions.js — NYSE session dates for the device store (weekdays, full
// holidays skipped: utils/marketSession.isHolidayISO, the app's one calendar). Small: the page's
// prefetch reads it (fresh.js) as well as the worker.

import { isHolidayISO } from '../../utils/marketSession'

/** Is ISO date `iso` ('YYYY-MM-DD') a trading session? */
export function sessionISO(iso) {
  const wd = new Date(`${iso}T12:00:00Z`).getUTCDay()
  return wd !== 0 && wd !== 6 && !isHolidayISO(iso)
}

function _step(day, dir) {
  const d = new Date(`${day}T12:00:00Z`)
  for (let i = 0; i < 14; i++) {
    d.setUTCDate(d.getUTCDate() + dir)
    const iso = d.toISOString().slice(0, 10)
    if (sessionISO(iso)) return iso
  }
  return null
}
/** The trading session before ISO date `day`. */
export const prevSessionISO = (day) => _step(day, -1)
/** The trading session after ISO date `day`. */
export const nextSessionISO = (day) => _step(day, +1)

/**
 * (2026-12-08) THE END OF A NO-BARS PROOF made as of session `asof` (the build's absent list), epoch ms: 08:00 UTC on the
 * date of the session after `asof` (04:00 EDT / 03:00 EST), at or before that session's first extended-hours minute in
 * either season. null when no next session is known (no claim). A proof through `asof` says nothing of a LATER session:
 * from its first minute the symbol may trade (2026-12-08: six symbols listed through 12/07 traded on 12/08), and a claim
 * made then would paint "no data" before the server's candles. The engine hands out this bound (absentFor) and the page
 * holds a leader to it (client isAbsent: a tab on older code may lead).
 */
export function absentProofUntil(asof) {
  if (typeof asof !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(asof)) return null
  let next = null
  try { next = nextSessionISO(asof) } catch { return null }   // (an impossible date: no claim)
  return next ? Date.UTC(+next.slice(0, 4), +next.slice(5, 7) - 1, +next.slice(8, 10), 8) : null
}

/**
 * (2026-12-08) THE NO-DATA REASONS THAT NO TRADE IN A SESSION CAN UNDO, as the server spells them (the seed manifest's
 * `absent.reasons`, api/services/ffseed.py _absent_reasons). Each is re-decided by the next nightly build, never by a
 * minute of the session:
 *   - `delisted`: the server answers a registered dead entity so (bars_fetch.delisted_serve_record) until its store holds a
 *     DAILY row with a trade after the record's last date, and that verdict is kept per ET day. A reused ticker that starts
 *     trading today gets its daily row at the earliest after today's close: through today's session the server itself
 *     still answers `delisted`, and the next build (which reads the same rule) leaves it out.
 *   - `no_provider_data`: listed only for an index name of the search universe that the live stock path asks the stock
 *     providers for (routers/bars.no_provider_data_intraday_symbols, the night's proof holding): no session's trading
 *     gives a bare index name stock bars.
 * The plain list (no reason: "no intraday bars through `asof`") is NOT one of them: a listed symbol may trade the next
 * session (2026-12-08: six did), so its claim ends at that session's open (absentProofUntil).
 */
export const STRUCTURAL_ABSENT_REASONS = Object.freeze(['delisted', 'no_provider_data'])

/**
 * (2026-12-08) THE ONE PREDICATE FOR HOW LONG A NO-DATA CLAIM MADE AS OF SESSION `asof` HOLDS, epoch ms (null: no claim).
 *   - `reason` empty, or not a STRUCTURAL_ABSENT_REASONS one: absentProofUntil (the next session's open);
 *   - a structural reason: through the END of the session after `asof` (00:00 UTC after its date: 19:00 EST / 20:00 EDT,
 *     at or before its last extended-hours minute in either season). It holds until the next build's list replaces it
 *     (that build's as-of is the next session) and never past that session: a browser that missed the build stops
 *     claiming then. (A cap of 36 h after the as-of close would end a Friday list on Sunday and leave Monday's session
 *     unclaimed; on a weekday this bound is 27 to 28 h after the as-of close.)
 * The engine hands out these bounds (absentFor) and the page holds every leader to them (client isAbsent).
 */
export function absentClaimUntil(asof, reason) {
  const open = absentProofUntil(asof)   // (validates `asof` and its next session: null, no claim of any reason)
  if (open == null || !reason || !STRUCTURAL_ABSENT_REASONS.includes(reason)) return open
  const next = nextSessionISO(asof)
  return Date.UTC(+next.slice(0, 4), +next.slice(5, 7) - 1, +next.slice(8, 10) + 1)   // 00:00 UTC after its date
}

/** YYYYMMDD number → 'YYYY-MM-DD'. */
export const isoOfYmd = (n) => `${Math.floor(n / 10000)}-${String(Math.floor(n / 100) % 100).padStart(2, '0')}-${String(n % 100).padStart(2, '0')}`
