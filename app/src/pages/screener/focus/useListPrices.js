// The live quotes of the stocks a Screener list shows, price and change of each from one moment (livePrice.js oneMoment).
// Every list, sheet and card of the Screener reads them here, never from useRealtimePrices itself (useListPrices.test.jsx).
import { useMemo } from 'react'
import useRealtimePrices from '../../../hooks/useRealtimePrices'
import useMarketOpen from '../../../hooks/useMarketOpen'
import { oneMoment } from './livePrice'

const NONE = Object.freeze({})

export default function useListPrices(tickers) {
  const { prices = NONE } = useRealtimePrices(tickers) || {}
  const market = useMarketOpen()
  return useMemo(() => oneMoment(prices, market), [prices, market])
}
