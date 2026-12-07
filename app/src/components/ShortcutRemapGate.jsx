// The app-root door for custom chart keys (2026-12-06). Kept tiny on purpose: it imports nothing from the chart.
// The remapper (and the chart's shortcut table it needs) is a lazy chunk fetched ONLY for a signed-in member who
// has saved at least one custom key, so the entry bundle and everyone else pay nothing.
import { lazy, Suspense } from 'react'
import { useAuth } from '../context/AuthContext'
import usePreferences from '../hooks/usePreferences'

const ShortcutRemapForPref = lazy(() => import('./ShortcutRemapper').then((m) => ({ default: m.ShortcutRemapForPref })))

export const hasCustomKeys = (raw) => {
  if (!raw) return false
  if (typeof raw === 'object') return Object.keys(raw).length > 0
  const s = String(raw).trim()
  return s !== '' && s !== '{}' && s !== 'null'
}

function ForMember() {
  const { prefs } = usePreferences()
  const raw = prefs?.shortcut_overrides
  if (!hasCustomKeys(raw)) return null
  return <Suspense fallback={null}><ShortcutRemapForPref raw={raw} /></Suspense>
}

export default function ShortcutRemapGate() {
  const { loading, user } = useAuth()
  if (loading || !user) return null
  return <ForMember />
}
