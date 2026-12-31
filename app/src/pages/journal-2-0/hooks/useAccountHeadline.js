// The chosen account's value and its day (lib/accountHeadline.js), from the open book the caller already holds (useOpenBook.js).
import { useMemo } from 'react'
import useJ2SelectedAccount from './useJ2SelectedAccount'
import useJ2BrokerPerformance from './useJ2BrokerPerformance'
import { brokerLiveSummary } from '../../../lib/journal-2-0'
import { accountHeadline, isBrokerAccount } from '../lib/accountHeadline'

/** `headline`: null for an account kept by hand and for all accounts together. `live` and `optionMarketValue` are what it was added up
 *  from, for the account's chart. ⛔ From the WHOLE book (`held`), whatever a board's filter leaves on the screen: an account is worth its
 *  cash and everything in it. */
export default function useAccountHeadline({ held, heldOptions, prices, optionMarks, preferBrokerMarks }) {
  const { account } = useJ2SelectedAccount()
  const ofBroker = isBrokerAccount(account)
  // The chosen account's own history, never that of all brokers together: with two connected, one account's name stood over the sum of
  // both. One read, shared with the chart (the same address), and none at all for an account kept by hand.
  const { data } = useJ2BrokerPerformance(ofBroker ? account.id : null, '1W')
  const todayIso = useMemo(() => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), [])
  return useMemo(() => {
    if (!ofBroker) return { account, headline: null, live: null, optionMarketValue: 0 }
    const live = brokerLiveSummary(account, held, heldOptions, prices, todayIso, optionMarks, preferBrokerMarks)
    const optionMarketValue = heldOptions.reduce((sum, o) => {
      if (o.source !== 'broker') return sum
      const mark = optionMarks?.[o.id]?.currentValue
      const v = Number.isFinite(mark) ? mark : o.brokerCurrentValue
      return sum + (Number.isFinite(v) ? v : 0)
    }, 0)
    const headline = accountHeadline({ account, live, perfBase: data?.endEquity, positions: held, prices, optionMarketValue, todayIso, preferBrokerMarks })
    return { account, headline, live, optionMarketValue }
  }, [ofBroker, account, held, heldOptions, prices, optionMarks, preferBrokerMarks, todayIso, data])
}
