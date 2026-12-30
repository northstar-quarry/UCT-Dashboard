/**
 * SyncFreshnessChip — how fresh the broker's trades are, in a few words ("Up to date, 12 minutes ago") with "Sync now" beside
 * them. The same words as the line over the open positions (trust/brokerWords.js), read from the same `/api/j2/broker/status`
 * other places ask for (no poller of its own: SWR shares the key).
 *
 * Broker accounts only: nothing for a member without a broker, so it is safe on any page.
 */
import { useState } from 'react'
import useSWR from 'swr'
import { brokersState, broughtWords, syncCounts } from './trust/brokerWords'
import styles from './SyncFreshnessChip.module.css'

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => (r.ok ? r.json() : {}))

export default function SyncFreshnessChip({ onSynced }) {
  const { data, mutate } = useSWR('/api/j2/broker/status', fetcher, {
    refreshInterval: 60_000,
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  })
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState(null)

  const accounts = data?.accounts || []
  if (!data?.connected || accounts.length === 0) return null
  const state = said || brokersState(accounts)

  const syncNow = async () => {
    setBusy(true)
    setSaid(null)
    try {
      const res = await fetch('/api/j2/broker/sync?full=1&force=1', {
        method: 'POST',
        credentials: 'include',
      })
      if (!res.ok) throw new Error(`${res.status}`)
      setSaid({ words: broughtWords(syncCounts(await res.json())) })
      await mutate()
      onSynced?.()
    } catch (e) {
      console.error('Broker sync failed:', e)
      setSaid({ level: 2, words: 'The sync did not work. Try again in a few minutes' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className={styles.chip} role="status">
      <span className={styles.label} data-level={state.level || undefined}>{busy ? 'Asking your broker…' : state.words}</span>
      <button type="button" className={styles.btn} onClick={syncNow} disabled={busy}>
        {busy ? 'Syncing…' : 'Sync now'}
      </button>
    </span>
  )
}
