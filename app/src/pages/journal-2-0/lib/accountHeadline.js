// What a broker account is worth now, and what the day did to it. Worked out in one place, so the strip over the open positions
// (components/OpenBookStats.jsx) and the account's own chart (components/BrokerAccountHero.jsx) can never say two numbers.
import { effectiveBrokerCash, extendedSessionSplit, vintageLabel } from '../../../lib/journal-2-0'

// How far the live sum may stand from the broker's own number: 15% of the account or $1,000, whichever is more. That covers a real
// day's move and a small account, and refuses a sum with positions missing from it.
const HEADLINE_DIVERGENCE_PCT = 0.15
const HEADLINE_DIVERGENCE_FLOOR = 1000

/**
 * The account's value.
 *
 * What the broker reported (`brokerTotalEquity`) is the anchor of record. The live sum (`liveNetLiq`: cash and the market value of
 * what is held) is shown only while it agrees with that, so a book with positions missing can never set a full margin debit against
 * part of the market value and turn a funded account deeply negative (the −$17,774-against-+$9,588 bug). Where they part, the broker's
 * own number stands. Without a live sum: the last value of the account's own history (`perfBase`), then the broker's number.
 *
 * @param {{brokerTotalEquity?: number, liveNetLiq?: number, perfBase?: number}} args
 * @returns {number|null}
 */
export function resolveHeadlineEquity({ brokerTotalEquity, liveNetLiq, perfBase } = {}) {
  const truth = Number.isFinite(brokerTotalEquity) ? brokerTotalEquity : null
  const live = Number.isFinite(liveNetLiq) ? liveNetLiq : null
  const base = Number.isFinite(perfBase) ? perfBase : null
  if (live != null) {
    if (truth == null) return live
    // The broker's number is from this morning's sync and the live sum is there to show today's move, so a real gain and a moderate
    // loss must both come through. Only missing positions are the danger, and they can only push the sum far BELOW the broker's.
    const tol = Math.max(HEADLINE_DIVERGENCE_PCT * Math.abs(truth), HEADLINE_DIVERGENCE_FLOOR)
    const blewUp = (truth > 0 && live <= 0) || (live < truth - tol && live < truth / 2)
    return blewUp ? truth : live
  }
  return base != null ? base : truth
}

/** Whether what an account is worth comes from a broker. Of one kept by hand nothing here is known. */
export const isBrokerAccount = account => account?.balanceSource === 'broker' && account?.brokerTotalEquity != null

/** The account in one line, or null for one kept by hand: { value, today, todayPct, word, after, from, buyingPower }. `today` is null while nobody knows it.
 *  `word`: what `today` is ("today", or "overnight" before the open). `after`: { dollar, pct } since the close, while after-hours
 *  trading goes on. `from`: where the prices are from, when they are not all live. `live`: brokerLiveSummary, null when the account's
 *  own book cannot be added up. */
export function accountHeadline({ account, live = null, perfBase = null, positions = [], prices = null, optionMarketValue = 0, todayIso, preferBrokerMarks = false }) {
  if (!isBrokerAccount(account)) return null
  // Where nothing that is held has a price of now, nobody knows what the day did. ⛔ (2027-01-02) "$0.00 today" stood there, at every opening for a
  // moment and for as long as the prices could not be read, and the line of the day was bent down to it.
  const has = live?.vintage?.components
  const unknown = Boolean(has) && !preferBrokerMarks && !has.live && has.broker + has.cost > 0 && !live.today
  const day = unknown ? null : live
  const head = {
    value: resolveHeadlineEquity({ brokerTotalEquity: account.brokerTotalEquity, liveNetLiq: live?.netLiq, perfBase: perfBase ?? account.brokerTotalEquity }),
    buyingPower: account.brokerBuyingPower ?? null,
    today: day?.today ?? null, todayPct: day?.todayPct ?? null, word: 'today', after: null, from: vintageLabel(live?.vintage),
  }
  // ⛔ Under the broker's own marks the day is not split into the session and what came after it: the split is made of our feed's
  // prices, and one line would then be two vendors' (measured 2026-08-29: −$30.71 where the broker's app showed +$2.28).
  // Only what this broker sent, as in the account's value (brokerLiveSummary): not what was typed in here, or moved here from another one.
  const its = (positions || []).filter((p) => p?.source === 'broker')
  const split = live && !preferBrokerMarks ? extendedSessionSplit(its, prices, { cash: effectiveBrokerCash(account) ?? 0, optionMarketValue, optionsToday: live.optionsToday, todayIso, sold: account.closedInSession }) : null
  if (!split) return head
  if (split.session !== 'post_market') return { ...head, word: 'overnight' }
  // After the close "today" stands still at 4 pm and the move since has its own words.
  return { ...head, today: split.regularDollar, todayPct: split.regularPct, after: { dollar: split.extDollar, pct: split.extPct } }
}
