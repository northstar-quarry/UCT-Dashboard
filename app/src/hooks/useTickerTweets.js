import useSWR from 'swr'
import { showXPosts } from '../lib/xPosts'

const fetcher = (url) => fetch(url).then((r) => (r.ok ? r.json() : []))

/**
 * Fetch tweets that mention a specific ticker.
 * Used by EarningsModal on open + by MoversSidebar's expanded-row panel.
 * Inside the phone apps it asks for nothing and answers with no data (lib/xPosts.js).
 */
export default function useTickerTweets(sym, { hours = 24, enabled = true } = {}) {
  const key = enabled && sym && showXPosts() ? `/api/tweets/ticker/${sym}?hours=${hours}` : null
  return useSWR(key, fetcher, { revalidateOnFocus: false })
}
