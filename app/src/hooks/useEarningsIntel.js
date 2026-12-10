import { useEffect, useRef, useSyncExternalStore } from 'react'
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
  const { data, error, isLoading, mutate } = useSWR(earningsIntelKey(sym), fetcher, OPTIONS)
  // A server answer with no quarters is a build that failed halfway: it never blanks a table.
  const answer = data?.quarters?.length || !packed ? data : undefined
  const intel = newerEarnings(answer, packed)

  // This company has reported since what is on screen was built: ask again, once per report.
  const changedAt = useSyncExternalStore(onEarningsChanged, () => earningsChangedAt(sym))
  const heldAt = Number(intel?.meta?.retrieved_at) || 0
  const asked = useRef('')
  useEffect(() => {
    const key = `${sym}:${changedAt}`
    if (!heldAt || changedAt <= heldAt || asked.current === key) return
    asked.current = key
    mutate()
  }, [sym, changedAt, heldAt, mutate])
  return { data: intel, error, isLoading: isLoading && !intel, mutate }
}
