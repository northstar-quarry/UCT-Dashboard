// The iOS app's Share button (App Store readiness, audit rank 1d): opens the system share sheet with
// a link to this page, through lib/nativeBridge.js `share` ({ title, text, url }).
//
// ⛔ Renders NOTHING outside a shell that declares `share` (every browser and the desktop app), so the
// web and desktop pages are unchanged. The link is always this site's own https URL (the shell refuses
// any other scheme), built from `path`, which defaults to the page the member is on.
import { useState } from 'react'
import UIcon from './ui/UIcon'
import { hasNativeCapability, share } from '../lib/nativeBridge'
import styles from './NativeShareButton.module.css'

/** The absolute URL to share for a same-site path ('/research/NVDA'); the current page when empty. */
export function shareUrl(path) {
  try {
    const loc = window.location
    const u = new URL(path || `${loc.pathname}${loc.search}`, loc.origin)
    return u.origin === loc.origin ? u.href : null   // never another site ('//x.example/...')
  } catch {
    return null
  }
}

export default function NativeShareButton({ title, text, path, label = 'Share', className, testId = 'native-share' }) {
  const [busy, setBusy] = useState(false)
  if (!hasNativeCapability('share')) return null
  const onClick = async () => {
    if (busy) return
    const url = shareUrl(path)
    if (!url) return
    setBusy(true)
    try {
      await share({ title, text, url })
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      type="button"
      className={className ? `${styles.btn} ${className}` : styles.btn}
      onClick={onClick}
      disabled={busy}
      aria-label={title ? `${label}: ${title}` : label}
      data-testid={testId}
    >
      <UIcon name="share" size={14} />
      <span>{label}</span>
    </button>
  )
}
