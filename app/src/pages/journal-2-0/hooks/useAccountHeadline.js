// The chosen account's value and its day (lib/accountHeadline.js), from the open book the caller already holds (useOpenBook.js).
import { useMemo } from 'react'
import useJ2SelectedAccount from './useJ2SelectedAccount'
import useJ2BrokerPerformance from './useJ2BrokerPerformance'
import useShownSession from '../../../hooks/useShownSession'
import { brokerLiveSummary } from '../../../lib/journal-2-0'
import { accountHeadline, isBrokerAccount } from '../lib/accountHeadline'

/** `headline`: null for an account kept by hand and for all accounts together. `live` and `optionMarketValue` are what it was added up
 *  from, for the account's chart. ⛔ From the WHOLE book (`held`), whatever a board's filter leaves on the screen: an account is worth its
 *  cash and everything in it. ⛔ And from nothing while the book is on its way (`waiting`): the cash alone stood there as the account's value, with
 *  "$0 today", at every opening and after every change of the account (until 2027-01-02). The broker's own number stands until then. */
export default function useAccountHeadline({ held, heldOptions, prices, optionMarks, preferBrokerMarks, waiting = false }) {
  const { account } = useJ2SelectedAccount()
  const ofBroker = isBrokerAccount(account)
  // The chosen account's own history, never that of all brokers together: with two connected, one account's name stood over the sum of
  // both. One read, shared with the chart (the same address), and none at all for an account kept by hand.
  const { data } = useJ2BrokerPerformance(ofBroker ? account.id : null, '1W')
  const todayIso = useShownSession()
  return useMemo(() => {
    if (!ofBroker) return { account, headline: null, live: null, optionMarketValue: 0 }
    const live = waiting ? null : brokerLiveSummary(account, held, heldOptions, prices, todayIso, optionMarks, preferBrokerMarks)
    const optionMarketValue = heldOptions.reduce((sum, o) => {
      if (o.source !== 'broker') return sum
      const mark = optionMarks?.[o.id]?.currentValue
      const v = Number.isFinite(mark) ? mark : o.brokerCurrentValue
      return sum + (Number.isFinite(v) ? v : 0)
    }, 0)
    const headline = accountHeadline({ account, live, perfBase: data?.endEquity, positions: held, prices, optionMarketValue, todayIso, preferBrokerMarks })
    return { account, headline, live, optionMarketValue }
  }, [ofBroker, waiting, account, held, heldOptions, prices, optionMarks, preferBrokerMarks, todayIso, data])
}
