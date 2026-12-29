/** Journal 2.0 — the shared closed trades of one trader, newest first. SWR-backed, auth-guarded. */

import useSWR from 'swr'

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

export default function useJ2CommunityTrades(traderId) {
  const { data, error, isLoading, mutate } = useSWR(
    `/api/j2/community/trades?trader=${encodeURIComponent(traderId)}`,
    fetcher,
    { refreshInterval: 30_000, revalidateOnFocus: false, shouldRetryOnError: false },
  )
  return {
    trades: data?.trades ?? [],
    isLoading,
    error,
    refresh: () => mutate(),
  }
}
