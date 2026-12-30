import useMobileSWR from './useMobileSWR'
import { showXPosts } from '../lib/xPosts'

const fetcher = (url) => fetch(url).then((r) => (r.ok ? r.json() : []))

/**
 * Tickers mentioned in tweets in the last `hours`, NOT in current movers.
 * Polled at 30s on MoversSidebar — matches the movers feed cadence.
 * Inside the phone apps it asks for nothing and answers with no data (lib/xPosts.js).
 */
export default function useTapeFeed({ hours = 12, limit = 15 } = {}) {
  return useMobileSWR(
    showXPosts() ? `/api/tweets/tape?hours=${hours}&limit=${limit}` : null,
    fetcher,
    { refreshInterval: 30000, marketHoursOnly: true },
  )
}
