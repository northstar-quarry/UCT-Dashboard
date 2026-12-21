// "This version of the app is no longer supported" (iOS app lane E, the web half of the minimum app version; the
// desktop app from 2026-12-21). The server holds the floor per platform (APP_MIN_VERSION_IOS / _ANDROID / _DESKTOP,
// GET /api/app/config, api/services/app_config.py); lib/appUpdate.js decides. Unset, unreadable or a shell that cannot
// say its version means nothing shows, so a typo can never lock a member out.
//
// Phones: Update goes through the shell's `app-update` capability (its own store page); a shell without it gets the
// store link. Desktop: the app downloads updates by itself, so once the newer version is downloaded the button is
// "Restart to update" (the shell's normal quit, then install); until then "Download the latest version" opens the
// installer page in the browser. This reaches every desktop shell already installed, old ones included (each reports
// its version through getInfo), and the shell from 0.1.22 also fetches the update at once when it is below the floor.
// Mounted by App.jsx inside an app shell only (lazy), never in a browser; desktop: the main window only, never a pop-out.
import { useEffect, useState } from 'react'
import { appUpdateState } from '../lib/appUpdate'
import { getNativeInfo, hasNativeCapability, openAppStore } from '../lib/nativeBridge'
import { getAppUpdate, onAppUpdate, restartToUpdate } from '../lib/desktopBridge'
import { isTerminalPopoutChild } from '../lib/reloadGuard'
import styles from './PhoneAppUpdate.module.css'

export const TITLE = 'Update UCT Intelligence'
export const BODY = 'This version of the app is no longer supported. Update it from the App Store to keep going.'
export const DESKTOP_BODY = 'This version of the desktop app is no longer supported. Update it to keep going.'
export const DESKTOP_READY = 'The new version is downloaded and installs in a few seconds.'

export default function PhoneAppUpdate() {
  const [state, setState] = useState(null)
  const [ready, setReady] = useState(null) // desktop: the update the shell has downloaded ({ version }), or null

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const [shell, res] = await Promise.all([getNativeInfo(), fetch('/api/app/config', { credentials: 'omit' })])
        if (!res.ok) return
        const next = appUpdateState(shell, await res.json())
        if (!live || !next.required) return
        // a desktop board or Terminal pop-out never shows it: the main window does
        if (next.platform === 'desktop' && (window.opener || isTerminalPopoutChild())) return
        setState(next)
      } catch { /* unknown is "no update required" */ }
    })()
    return () => { live = false }
  }, [])

  const desktop = state?.platform === 'desktop'
  useEffect(() => {
    if (!desktop) return undefined
    let live = true
    getAppUpdate().then((u) => { if (live) setReady((cur) => cur ?? u) })
    const off = onAppUpdate((u) => setReady(u))
    return () => { live = false; off() }
  }, [desktop])

  if (!state) return null
  if (desktop) {
    return (
      <div className={styles.scrim} role="alertdialog" aria-modal="true" aria-labelledby="phone-app-update-title"
        aria-describedby="phone-app-update-body" data-testid="phone-app-update">
        <div className={styles.card}>
          <h2 id="phone-app-update-title" className={styles.title}>{TITLE}</h2>
          <p id="phone-app-update-body" className={styles.body}>{ready ? DESKTOP_READY : DESKTOP_BODY}</p>
          {ready
            ? <button type="button" className={styles.btn} onClick={() => restartToUpdate()}>Restart to update</button>
            : state.storeUrl
              ? <a className={styles.btn} href={state.storeUrl} target="_blank" rel="noopener noreferrer">Download the latest version</a>
              : null}
        </div>
      </div>
    )
  }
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
