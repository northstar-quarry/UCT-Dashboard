// "This version of the app is no longer supported" (iOS app lane E, the web half of the minimum app
// version). The server holds the floor per platform (APP_MIN_VERSION_IOS / _ANDROID, GET /api/app/config,
// api/services/app_config.py); lib/appUpdate.js decides. Unset, unreadable or a shell that cannot say its
// version means nothing shows, so a typo can never lock a member out. Update goes through the shell's
// `app-update` capability (its own store page); a shell without it gets the store link.
// Mounted by App.jsx only inside the iOS / Android app (lazy), never in a browser or the desktop app.
import { useEffect, useState } from 'react'
import { appUpdateState } from '../lib/appUpdate'
import { getNativeInfo, hasNativeCapability, openAppStore } from '../lib/nativeBridge'
import styles from './PhoneAppUpdate.module.css'

export const TITLE = 'Update UCT Intelligence'
export const BODY = 'This version of the app is no longer supported. Update it from the App Store to keep going.'

export default function PhoneAppUpdate() {
  const [state, setState] = useState(null)

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const [shell, res] = await Promise.all([getNativeInfo(), fetch('/api/app/config', { credentials: 'omit' })])
        if (!res.ok) return
        const next = appUpdateState(shell, await res.json())
        if (live && next.required) setState(next)
      } catch { /* unknown is "no update required" */ }
    })()
    return () => { live = false }
  }, [])

  if (!state) return null
  const native = hasNativeCapability('app-update')
  return (
    <div className={styles.scrim} role="alertdialog" aria-modal="true" aria-labelledby="phone-app-update-title"
      aria-describedby="phone-app-update-body" data-testid="phone-app-update">
      <div className={styles.card}>
        <h2 id="phone-app-update-title" className={styles.title}>{TITLE}</h2>
        <p id="phone-app-update-body" className={styles.body}>{BODY}</p>
        {native || !state.storeUrl
          ? <button type="button" className={styles.btn} onClick={() => openAppStore()}>Update</button>
          : <a className={styles.btn} href={state.storeUrl} target="_blank" rel="noopener noreferrer">Update</a>}
      </div>
    </div>
  )
}
