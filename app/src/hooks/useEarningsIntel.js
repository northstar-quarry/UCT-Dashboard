import { useEffect, useMemo, useSyncExternalStore } from 'react'
import useSWR from 'swr'
import { sectionFetcher } from '../components/research/sections/sectionFetch'
import { earningsChangedAt, earningsFlash, newerEarnings, onEarningsChanged, packedEarnings } from '../lib/earningsPack'

export const earningsIntelKey = (sym) => sym ? `/api/earnings-intel/${encodeURIComponent(sym)}` : null

const OPTIONS = { revalidateOnFocus: false, dedupingInterval: 300000 }

/** `intel` carrying the newswire's quarter as `flash`, unless it already has that quarter. */
export function withFlash(intel, flash) {
  if (!intel || !flash) return intel
  const there = (intel.quarters || []).some(q => q.fiscal_year === flash.fiscal_year
    && q.fiscal_quarter === flash.fiscal_quarter)
  return there ? intel : { ...intel, flash }
}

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

  // Seconds after a report only the newswire has it. It stands beside the record, never in it,
  // and gives way the moment the record carries that quarter itself.
  const flash = useSyncExternalStore(onEarningsChanged, () => earningsFlash(sym))
  const shown = useMemo(() => withFlash(intel, flash), [intel, flash])
  return { data: shown, error, isLoading: isLoading && !intel, mutate }
}
