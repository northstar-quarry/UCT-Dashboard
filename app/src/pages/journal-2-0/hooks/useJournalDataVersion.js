/**
 * useJournalDataVersion — keeps an open journal current without a page change.
 *
 * Polls the member's change counter (one indexed row; see
 * api/services/journal_two/data_version.py) and, when the number moves, revalidates
 * every journal data view through `invalidateJournal`. That is what makes a broker
 * sync, an import or an edit on another device show up on a page that is already open.
 *
 * The first reading only sets the baseline: the views on screen were fetched moments
 * ago, so there is nothing to refresh yet.
 *
 * The poll goes through `useMobileSWR`: paused on a hidden tab, slowed off-hours and
 * on touch devices. It also re-checks when the window regains focus.
 */
import { useEffect, useRef } from 'react'
import { useSWRConfig } from 'swr'
import useMobileSWR from '../../../hooks/useMobileSWR'
import { DATA_VERSION_URL, invalidateJournal } from '../lib/invalidateJournal'

export const DATA_VERSION_POLL_MS = 10_000

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

export default function useJournalDataVersion({ enabled = true } = {}) {
  const { mutate } = useSWRConfig()
  const { data, mutate: recheck } = useMobileSWR(enabled ? DATA_VERSION_URL : null, fetcher, {
    refreshInterval: DATA_VERSION_POLL_MS,
    marketHoursOnly: true,
    revalidateOnFocus: true,
    shouldRetryOnError: false,
    dedupingInterval: 2_000,
  })
  const version = typeof data?.version === 'number' ? data.version : null
  const seen = useRef(null)

  useEffect(() => {
    if (version == null) return
    if (seen.current == null) { seen.current = version; return }
    if (version === seen.current) return
    seen.current = version
    invalidateJournal(mutate)
  }, [version, mutate])

  // `recheck` reads the counter now instead of at the next tick (after a sync was started).
  return { version, changedAt: data ? data.updatedAt : null, recheck }
}
