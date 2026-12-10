// The part of the trading day it is right now, from the app's own market calendar (holidays and early closes
// included): 'premarket' before the open on a trading day, 'market' during the regular session, 'postclose' the
// rest of the time (evenings, weekends, holidays). The same three the Today page arranges itself by.
import { sessionState } from '../../../lib/marketClock/marketClock'

export function sessionNow(now = new Date()) {
  const s = sessionState(now)
  return s.isPremarket ? 'premarket' : s.isOpen ? 'market' : 'postclose'
}
