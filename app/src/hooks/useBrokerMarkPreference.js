import useMarketOpen from './useMarketOpen'
import { expectedLatestDailySessionET } from '../utils/marketSession'
import { marksAreOf, preferBrokerMarks } from '../lib/journal-2-0'

const NONE = []

/**
 * Should this broker account's rows be valued at the BROKER's own marks?
 *
 * The two clocks this needs already exist and are NOT re-implemented here:
 * `useMarketOpen` owns the session state and `marketSession` owns "which
 * session is the most recent closed one". This hook only joins them to the
 * pure decision in `preferBrokerMarks` (whose Python mirror is
 * broker/composition.py :: prefer_broker_marks, held by parity fixtures).
 *
 * Every surface that prices a broker position must pass the SAME value —
 * the hero and the rows beneath it have to agree on which vendor's marks
 * they are showing, or the rows stop summing to the number above them.
 *
 * ⛔ (2027-01-02) Also with "All accounts" chosen (`account` null): then when every linked one of `accounts` was read after the close. Always false
 * there, the same holding stood at $103.50 at night that its own account had at $102.00.
 *
 * @param {{brokerBalanceSyncedAt?: string}|null} account  the chosen one
 * @param {{accounts?: object[], positions?: object[]}} [book]  all of them, and what is held: its broker's prices must be of that session too
 * @returns {boolean}
 */
export default function useBrokerMarkPreference(account, { accounts = NONE, positions = NONE } = {}) {
  const { sessionClosed, lastClosedSessionET } = useMarkPreferenceContext()
  const of = account ? [account] : accounts.filter((a) => a.balanceSource === 'broker')
  return of.length > 0 && of.every((a) => preferBrokerMarks(a, sessionClosed, lastClosedSessionET)) && marksAreOf(positions, lastClosedSessionET)
}

/**
 * The two session primitives, for surfaces that must decide over SEVERAL
 * accounts (the dashboard tile sums every broker account into one figure).
 * Those must require the preference to hold for EVERY account — accounts sync
 * on their own schedules, and mixing one broker's marks with another's live
 * prices inside a single total is a number from neither.
 */
export function useMarkPreferenceContext() {
  const { isOpen, isPremarket, isExtended } = useMarketOpen()
  return {
    sessionClosed: !isOpen && !isPremarket && !isExtended,
    lastClosedSessionET: expectedLatestDailySessionET(),
  }
}
