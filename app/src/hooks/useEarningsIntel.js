import { useEffect, useMemo, useSyncExternalStore } from 'react'
import useSWR from 'swr'
import { sectionFetcher } from '../components/research/sections/sectionFetch'
import { earningsChangedAt, newerEarnings, onEarningsChanged, packedEarnings } from '../lib/earningsPack'

export const earningsIntelKey = (sym) => sym ? `/api/earnings-intel/${encodeURIComponent(sym)}` : null

const OPTIONS = { revalidateOnFocus: false, dedupingInterval: 300000 }

/**
 * A company's earnings record: what this device holds, on the first render, then the server's
 * answer behind it. The one reader every earnings surface uses.
 *
 * `isLoading` is true only while there is nothing to show; `error` can be set with data on screen.
 */
export default function useEarningsIntel(sym, { fetcher = sectionFetcher } = {}) {
  const packed = sym ? packedEarnings(sym) : undefined
  const { data: got, error, isLoading, mutate } = useSWR(earningsIntelKey(sym), fetcher, OPTIONS)
  const data = got?.paywalled ? null : got
  // A server answer with no quarters is a build that failed halfway: it never blanks a table.
  const answer = data?.quarters?.length || !packed ? data : undefined
  const intel = useMemo(() => newerEarnings(answer, packed), [answer, packed])

  // This company has reported since what is on screen was built: ask again. An answer that is
  // still the old build does not ask a second time (nothing this depends on has moved).
  const changedAt = useSyncExternalStore(onEarningsChanged, () => earningsChangedAt(sym))
  const heldAt = Number(intel?.meta?.retrieved_at) || 0
  useEffect(() => {
    if (heldAt && changedAt > heldAt) mutate()
  }, [sym, changedAt, heldAt, mutate])
  return { data: intel, error, isLoading: isLoading && !intel, mutate }
}
