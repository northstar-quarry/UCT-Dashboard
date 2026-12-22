// Inside the phone app with the `live-activity` capability (mounted lazily by Layout; off first load). Null render.
//
// A lock-screen watch outlives the page that started it: the member starts it on the chart, then moves to the
// Journal, reloads, or comes back to the app an hour later. This host is what keeps it honest from anywhere in the
// app: it asks the shell what is running (at mount and at every resume), listens for the shell's own news (a push
// token, an end by Stop or a swipe), and while a watch runs it feeds it the same live price the rest of the app
// shows for that symbol (lib/lockScreenWatch.js: at most one update every 5 s). With nothing running it subscribes
// to no price at all.
import { useEffect, useSyncExternalStore } from 'react'
import useRealtimePrices from '../../hooks/useRealtimePrices'
import useWatchlistAlerts from '../../hooks/useWatchlistAlerts'
import { onAppResume, onLiveWatchChange } from '../../lib/nativeBridge'
import { feedWatch, getWatch, handleWatchChange, refreshWatch, subscribeWatch } from '../../lib/lockScreenWatch'

function WatchFeed({ symbol }) {
  const { prices } = useRealtimePrices([symbol])
  const { alerts } = useWatchlistAlerts()
  const row = prices?.[symbol]
  useEffect(() => {
    if (row) feedWatch(row, alerts)
  }, [row, alerts])
  return null
}

export default function LockScreenWatchHost() {
  const watch = useSyncExternalStore(subscribeWatch, getWatch, getWatch)
  useEffect(() => {
    refreshWatch()
    const offChange = onLiveWatchChange((e) => handleWatchChange(e))
    const offResume = onAppResume(() => { refreshWatch() })
    return () => { offChange(); offResume() }
  }, [])
  return watch.active ? <WatchFeed symbol={watch.symbol} /> : null
}
