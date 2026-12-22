// Settings > Account > Sign out: which version this is (top-tier audit #14). Support asks "what version are you on?";
// the answer was nowhere on screen. Two facts, both read, never typed: the website build this page was served
// (CLIENT_BUILT_AT, the same stamp the update watcher compares; '' in dev) and, inside the iPhone / iPad / Android or
// desktop app, the app's own version from the shell (getNativeInfo, the same reader the minimum-version notice uses).
import { useEffect, useState } from 'react'
import { CLIENT_BUILT_AT } from '../../lib/buildWatch'
import { getNativeInfo } from '../../lib/nativeBridge'

const APP_NAME = { ios: 'iPhone and iPad app', android: 'Android app', desktop: 'Desktop app' }

/** "Dec 22, 2026, 17:14 UTC" for an ISO stamp; '' when there is none. */
export function builtLabel(iso) {
  if (typeof iso !== 'string' || !iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  return `${day}, ${d.toISOString().slice(11, 16)} UTC`
}

export function versionLines({ builtAt = CLIENT_BUILT_AT, native = null } = {}) {
  const lines = []
  if (native?.appVersion) lines.push(`${APP_NAME[native.platform] || 'App'} ${native.appVersion}`)
  const built = builtLabel(builtAt)
  lines.push(built ? `Website build of ${built}` : 'Website development build')
  return lines
}

export default function AppVersion({ builtAt = CLIENT_BUILT_AT, readNative = getNativeInfo }) {
  const [native, setNative] = useState(null)
  useEffect(() => {
    let live = true
    Promise.resolve().then(readNative).then((n) => { if (live) setNative(n || null) }, () => {})
    return () => { live = false }
  }, [readNative])
  return (
    <span data-app-version style={{ display: 'grid', gap: 2, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
      {versionLines({ builtAt, native }).map((l) => <span key={l}>{l}</span>)}
    </span>
  )
}
