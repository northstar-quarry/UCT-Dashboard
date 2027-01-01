import useMarketOpen from './useMarketOpen'
import { shownSessionET } from '../utils/marketSession'

/**
 * The session whose move the prices show ('YYYY-MM-DD'), for every "Today" in money: today from 4:00 New York on a trading day,
 * otherwise the last one.
 *
 * ⛔ Never the calendar day. Until 2027-01-01 it was. From midnight on, and all weekend, a position opened in the last session
 * was measured from the close before it and not from its fill: "Today" said $70 where the evening had said $20.
 * (`useMarketOpen` renders again when pre-market begins, the minute the day turns. A page left open kept the day it was opened on.)
 */
export default function useShownSession() {
  useMarketOpen()
  return shownSessionET()
}
