import { useEffect } from 'react'
import { useSWRConfig } from 'swr'
import { useAuth } from '../../context/AuthContext'
import { getSnapshot } from '../../hooks/livePriceStore'
import { SAVE_EVERY_MS, saveOfflineSnapshots, setOfflineMember } from '../../lib/offlineSnapshot'

/** First save this long after the page opens: after the first paint and the first data, never competing with them. */
export const FIRST_SAVE_MS = 5_000

/**
 * The phone app's offline pages (uct-ios bridge v11 'offline-snapshot', lib/offlineSnapshot.js): while a signed-in
 * member uses the app, hands it the last Today / watchlist / chart it showed, so a cold start with no network opens
 * those read-only instead of an error screen. Mounted by Layout only in a shell with the capability, lazily.
 * Builds from what SWR and the live price store already hold: no request of its own. A save each minute at most,
 * and one when the app leaves the screen. Sign-out clears the app's copy (AuthContext logout).
 */
export default function OfflineSnapshotWriter() {
  const { user } = useAuth()
  const { cache } = useSWRConfig()
  const id = user?.id ?? null
  useEffect(() => {
    if (id == null) return undefined
    setOfflineMember(id)
    const save = (force) => {
      if (!force && document.visibilityState === 'hidden') return // nothing changes on a hidden page
      saveOfflineSnapshots({ cache, prices: getSnapshot(), force }).catch(() => {})
    }
    const first = setTimeout(() => save(false), FIRST_SAVE_MS)
    const every = setInterval(() => save(false), SAVE_EVERY_MS)
    const onHide = () => { if (document.visibilityState === 'hidden') save(true) }
    document.addEventListener('visibilitychange', onHide)
    return () => {
      clearTimeout(first)
      clearInterval(every)
      document.removeEventListener('visibilitychange', onHide)
      setOfflineMember(null) // stops saving; the app's copy is cleared only by sign-out or account deletion
    }
  }, [id, cache])
  return null
}
