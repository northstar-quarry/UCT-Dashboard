import { useEffect, useState, useSyncExternalStore } from 'react'
import UIcon from '../../../components/ui/UIcon'
import haptics from '../../../components/mobile/haptics'
import useRealtimePrices from '../../../hooks/useRealtimePrices'
import useWatchlistAlerts from '../../../hooks/useWatchlistAlerts'
import { getLiveWatchAvailability } from '../../../lib/nativeBridge'
import {
  canWatchSymbol, getWatch, lockScreenWatchSupported, marketsOpen, refreshWatch, startWatch, stopWatch, subscribeWatch,
  watchRefusal,
} from '../../../lib/lockScreenWatch'
import styles from './MobileCharts.module.css'

/* The phone chart's Tools sheet: "Watch on Lock Screen" (uct-ios lane L, capability `live-activity`).
 *
 * One row, three states: start a watch on this symbol, stop the one running on it, or move the watch here from
 * another symbol (one at a time). Drawn ONLY inside a phone app that has the capability and for a plain stock or
 * ETF ticker: a browser, the desktop app and an older phone app never see it (null, with no hook subscribed).
 * The live price and the member's alerts are the ones the chart already reads; nothing new is fetched to draw this.
 */
export default function LockScreenWatchRow({ sym, onDone }) {
  if (!lockScreenWatchSupported() || !canWatchSymbol(sym)) return null
  return <WatchRow sym={sym} onDone={onDone} />
}

function WatchRow({ sym, onDone }) {
  const watch = useSyncExternalStore(subscribeWatch, getWatch, getWatch)
  const { prices } = useRealtimePrices([sym])
  const { alerts } = useWatchlistAlerts()
  // null = the shell has not answered yet; then { available, reason }.
  const [availability, setAvailability] = useState(null)
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState('')

  useEffect(() => {
    let live = true
    refreshWatch()
    getLiveWatchAvailability().then((a) => { if (live) setAvailability(a || { available: false, reason: 'os' }) })
    return () => { live = false }
  }, [])

  // The phone cannot show one at all (an iPhone below iOS 16.2): no row, as in a browser.
  if (availability && !availability.available && availability.reason !== 'permission' && availability.reason !== 'disabled') return null

  const watchingThis = watch.active && watch.symbol === sym
  const watchingOther = watch.active && watch.symbol !== sym
  const closed = !watchingThis && !marketsOpen()
  const blocked = !watchingThis && availability?.reason === 'disabled'
  const hint = refusal || (blocked ? watchRefusal('disabled') : closed ? watchRefusal('closed') : '')

  const onTap = async () => {
    if (busy) return
    setBusy(true)
    setRefusal('')
    try {
      if (watchingThis) {
        await stopWatch()
        haptics.tap()
        onDone?.()
        return
      }
      const r = await startWatch(sym, prices?.[sym], alerts)
      if (r.ok) {
        haptics.success()
        onDone?.()
      } else {
        setRefusal(watchRefusal(r.reason))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className={styles.row}
        onClick={onTap}
        disabled={busy || !availability || blocked || closed}
        aria-pressed={watchingThis}
        aria-label={watchingThis ? `Stop watching ${sym} on the Lock Screen` : `Watch ${sym} on the Lock Screen`}
      >
        <span className={styles.rowIcon}><UIcon name={watchingThis ? 'eyeOff' : 'eye'} size={17} gold={watchingThis} /></span>
        <span className={styles.rowLabel}>{watchingThis ? `Stop watching ${sym}` : 'Watch on Lock Screen'}</span>
        <span className={styles.rowRight}>
          {watchingThis ? <span className={styles.rowSub}>On</span> : null}
          {watchingOther ? <span className={styles.rowSub}>Replaces {watch.symbol}</span> : null}
        </span>
      </button>
      {hint ? <div className={styles.rowHint} role="status">{hint}</div> : null}
    </>
  )
}
