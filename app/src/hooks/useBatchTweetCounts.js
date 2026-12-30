import { useMemo } from 'react'
import useMobileSWR from './useMobileSWR'
import { showXPosts } from '../lib/xPosts'

const fetcher = (url) => fetch(url).then((r) => (r.ok ? r.json() : {}))

/**
 * Returns { TICKER: count } for the given list of tickers, in last 24h.
 * Memoizes the URL based on a sorted/joined ticker list so swap-order
 * inputs don't double-fetch.
 * Inside the phone apps it asks for nothing and answers with no counts (lib/xPosts.js).
 */
export default function useBatchTweetCounts(tickers, { hours = 24 } = {}) {
  const shown = showXPosts()
  const url = useMemo(() => {
    if (!shown || !tickers || tickers.length === 0) return null
    const csv = [...new Set(tickers.map((t) => t.toUpperCase()))].sort().join(',')
    return `/api/tweets/has-tweets-batch?tickers=${csv}&hours=${hours}`
  }, [tickers, hours, shown])

  return useMobileSWR(url, fetcher, {
    refreshInterval: 30000,
    marketHoursOnly: true,
  })
}
