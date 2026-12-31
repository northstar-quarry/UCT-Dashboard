import { useEffect, useRef } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import { invalidateJournal } from '../lib/invalidateJournal'

const fetcher = (u) => fetch(u, { credentials: 'include' }).then((r) => (r.ok ? r.json() : null))

/**
 * Polls broker status while any account is warming (post-connect backfill).
 * Returns { warming, broker, refresh }. On warming true→false everything made of trades is read
 * again, so the journal fills in by itself; what is on screen stays until the new answer is there.
 */
export default function useBrokerWarming() {
  const { mutate } = useSWRConfig()
  const wasWarming = useRef(false)
  const { data } = useSWR('/api/j2/broker/status', fetcher, { refreshInterval: 25000 })

  const accounts = data?.accounts || []
  const warmingAcct = accounts.find((a) => a.warming)
  const warming = Boolean(warmingAcct)
  const broker = warmingAcct?.brokerageName

  useEffect(() => {
    if (wasWarming.current && !warming) invalidateJournal(mutate)
    wasWarming.current = warming
  }, [warming, mutate])

  return { warming, broker, refresh: () => mutate('/api/j2/broker/status') }
}
