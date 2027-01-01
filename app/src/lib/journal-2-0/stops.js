// Which stop counts: the one the member moved it to, or the one the trade was opened with, and when a stored one is none. All of the page
// asks here (calculations.js hands it on). A file of its own because a new note asks too, in the Notebook's first load, which has a limit.

/** Has the member raised the stop (to breakeven or into profit)? Such a stop is theirs, also when it is exactly at the entry. */
const stopWasMoved = (p) => Boolean(p.raiseToBreakeven) && p.breakevenStop > 0 && p.breakevenStop < Infinity

/**
 * The stop price actually used for live risk/heat math.
 * Breakeven override when raiseToBreakeven is true AND breakevenStop is set.
 * The server's rule is `stop_now` (api/services/placeholder_stop.py); both are held to stopNow.json.
 * @param {Position} p
 */
export const activeStop = (p) => (stopWasMoved(p) ? p.breakevenStop : p.stopPrice)

/** A stop at the entry or past it, in profit: it was moved there, so it is where the stop is NOW (`breakevenStop`), never the one the
 *  trade was opened with. As typed: strings are fine. */
export const stopInProfit = (side, entry, stop) => {
  const [e, s] = [Number(entry), Number(stop)]
  return e > 0 && s > 0 && (side === 'Short' ? s <= e : s >= e)
}

/** A stop a rounding-hair away from the entry is the entry: a later sync that refreshes one of the two leaves them that far apart
 *  (ORCL: stop 126.005 vs entry 126.0049). A real one is never within a tenth of a cent. */
const atEntry = (stop, entry) => Math.abs(stop - entry) <= Math.max(0.001, Math.abs(entry) * 1e-5)

/** Whether the stop a TRADE was opened with is one. The server's rule (api/services/placeholder_stop.py had_no_stop): 0 is stored for a
 *  trade logged without a stop, the entry price for a broker's import. On a share that costs a cent or two a tenth of a cent is a real
 *  stop: what counts as "at the entry" is never more than 0.02% of the price. */
export const isStop = (stop, entry) =>
  Number.isFinite(stop) && Number.isFinite(entry) && stop > 0 && entry > 0 && (!atEntry(stop, entry) || Math.abs(stop - entry) > entry * 2e-4)

/**
 * Broker imports have no stop; the NOT-NULL stop_price column is seeded with
 * entry_price as a placeholder. That placeholder means "no stop set" — it must
 * never feed risk/heat math or render as a real stop. ONE predicate, shared by
 * every surface (a copy per surface is how one of them drifts).
 * @param {Position} p
 */
export const isBrokerPlaceholderStop = (p) => {
  const active = activeStop(p)
  if (p?.source !== 'broker' || active == null || !Number.isFinite(p?.entryPrice)) return false
  // Until 2026-12-31 a broker's position whose stop had been raised to breakeven, exactly the entry, read "no stop" from then on.
  return !stopWasMoved(p) && atEntry(active, p.entryPrice)
}

/**
 * 🔴 THE STOP A POSITION IS ACTUALLY PROTECTED BY, or `null` when it has none.
 * **This is the predicate every surface should ask.** `isBrokerPlaceholderStop`
 * above answers a narrower question — "is this the broker's NOT-NULL seed" —
 * and three surfaces were asking it as though it were this one.
 *
 * Three ways a stored `stopPrice` is not a stop:
 *   1. The BROKER PLACEHOLDER (`stop === entry` on a broker row).
 *   2. NOT FINITE — null / undefined / NaN.
 *   3. 🔴 ZERO OR NEGATIVE. `api/services/journal_two/positions.py` stores
 *      `stop_price = 0.0` when `stopPrice` is omitted at create (it is
 *      optional), and that is a MANUAL row, so rule 1 never fires on it.
 *      Left through, a $0 stop renders as real protection and books the ENTIRE
 *      NOTIONAL as risk: 100 shares at $100 read "stop $0.00" and
 *      "$10,000.00 risk", twenty times the truth.
 *
 * ⭐ WHY IT LIVES HERE AND NOT ON ONE TILE. The rule shipped on the dashboard
 * cockpit first, and for one round the SAME position read "no stop, $0 risk"
 * there and "stop $0.00, full notional at risk" on the Journal's Positions tab
 * — the client holding two answers about one position's protection. The server
 * has had this rule the whole time (`api/services/portfolio_heat.py`:
 * `if stop <= 0: return True`).
 *
 * ⚠️ The client and server tolerance FORMS still differ (relative vs absolute
 * for rule 1); unifying them is separate, scoped work.
 * @param {Position} p
 * @returns {number|null}
 */
export const realStop = (p) => {
  if (isBrokerPlaceholderStop(p)) return null
  const s = activeStop(p)
  if (!Number.isFinite(s) || s <= 0) return null
  return s
}

/** True when a position has NO usable stop. The inverse of `realStop`, named
 *  for the question call sites actually ask. @param {Position} p */
export const hasNoRealStop = (p) => realStop(p) === null
