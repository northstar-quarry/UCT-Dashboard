// app/src/components/mobile/ConnectionBanner.jsx — the phone and tablet "offline / reconnecting" line (top-tier audit #5).
//
// The desktop app has had DesktopStaleBanner since plan 6.4; lib/recovery.js computes the same state for every member,
// but nothing on a phone showed it, so a phone that lost signal kept showing old numbers as if they were live.
// One quiet pill under the top bar, driven by the same appRecovery() state:
//   offline     "Offline. Prices on screen are not updating."   (after OFFLINE_DELAY_MS, so a blip never shows)
//   recovering  "Reconnecting…"                                (after RECOVERING_DELAY_MS: a normal resume or a brief
//                                                               reconnect finishes before it and shows nothing)
// It leaves the moment the state is idle again. No pulse, no flashing (endlessAnimations rail).
// Lazy (Layout), so it costs no page's first-open bytes; not drawn in the desktop app, whose own banner says this.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { appRecovery } from '../../lib/recovery'
import { isDesktopApp } from '../../lib/desktopBridge'
import styles from './ConnectionBanner.module.css'

export const OFFLINE_DELAY_MS = 1500
export const RECOVERING_DELAY_MS = 3000

const COPY = {
  offline: 'Offline. Prices on screen are not updating.',
  recovering: 'Reconnecting…',
}

// parity:counterpart the desktop app shows DesktopStaleBanner (DesktopBridgeSync.jsx) for the same state
export default function ConnectionBanner({ recovery = appRecovery(), desktop = isDesktopApp() }) {
  const state = useSyncExternalStore(recovery.subscribe, recovery.getState, () => 'idle')
  const [shown, setShown] = useState(null)
  useEffect(() => {
    if (state !== 'offline' && state !== 'recovering') { setShown(null); return undefined }
    // Already showing one: switch at once (offline -> reconnecting is news, not a blip).
    if (shown) { setShown(state); return undefined }
    const t = setTimeout(() => setShown(state), state === 'offline' ? OFFLINE_DELAY_MS : RECOVERING_DELAY_MS)
    return () => clearTimeout(t)
  }, [state]) // eslint-disable-line react-hooks/exhaustive-deps
  if (desktop || !shown) return null
  return (
    <div className={styles.banner} role="status" data-connection={shown}>
      <span className={styles.dot} aria-hidden="true" />
      {COPY[shown]}
    </div>
  )
}
