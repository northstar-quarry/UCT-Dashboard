import { useCallback, useEffect, useState } from 'react'
import { CheckGrid, SetRow, SoftCheck } from '../../pages/settings/SettingsKit'
import ErrorState from '../ErrorState'
import TileCard from '../TileCard'
import { showAppToast, FAILED_TOAST } from '../../lib/appToast'
import { isMobileApp } from '../../lib/nativeBridge'

// ── Settings → Notifications → "Which notifications" (Lane E2, parity with the phone app) ──────────────────────
// The per-kind switches the phone app has always had (AppPushRow's "What to send"), on the website and the desktop
// app. ONE source of truth: /api/notifications/kinds reads and writes the very rows the phone's switches write
// (api/routers/notification_kinds.py), so a kind turned off here is off on the phone and the other way round.
// The server lists only the kinds something can send (`app_push.offered_categories()`: a sender's kill switch off
// takes its switch away). Inside the phone app this renders nothing: the app's own row there carries these switches.
// parity:counterpart components/settings/AppPushRow.jsx (the phone app's "What to send")

export const KINDS_URL = '/api/notifications/kinds'

async function readKinds() {
  const r = await fetch(KINDS_URL, { credentials: 'same-origin' })
  if (r.status === 402 || r.status === 401) return { kinds: null }
  if (!r.ok) throw new Error('kinds')
  return r.json()
}

export default function NotificationKindsCard() {
  // parity:counterpart the phone app's own AppPushRow "What to send" carries these switches there
  const inApp = isMobileApp()
  const [kinds, setKinds] = useState(undefined)   // undefined = loading, null = not for this member
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    setFailed(false)
    try {
      const body = await readKinds()
      setKinds(body.kinds)
    } catch {
      setFailed(true)
    }
  }, [])

  useEffect(() => { if (!inApp) load() }, [inApp, load])

  const toggle = useCallback(async (id) => {
    const before = kinds
    const next = !before.find((k) => k.id === id)?.on
    setKinds((ks) => ks.map((k) => (k.id === id ? { ...k, on: next } : k)))
    try {
      const r = await fetch(KINDS_URL, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categories: { [id]: next } }),
      })
      if (!r.ok) throw new Error('save')
      const body = await r.json()
      setKinds(body.kinds)
    } catch {
      setKinds(before)
      showAppToast('That notification setting could not be saved. Try again.', 'error', FAILED_TOAST)
    }
  }, [kinds])

  if (inApp) return null
  if (failed && !kinds) {
    return (
      <TileCard icon="bell" title="Which notifications">
        <ErrorState compact testId="notify-kinds-error"
          message="Your notification choices could not be loaded right now." onRetry={load} />
      </TileCard>
    )
  }
  if (!kinds || kinds.length === 0) return null

  return (
    <TileCard icon="bell" title="Which notifications">
    <div data-testid="notify-kinds">
      <SetRow
        label="What to send"
        hint="Holds back push notifications on your browsers and phones. Morning Wire, UCT 20 and Community also stay out of your bell and the desktop app's pop-ups while off."
        align="top"
      >
        <CheckGrid cols={2}>
          {kinds.map((k) => (
            <SoftCheck key={k.id} checked={!!k.on} label={k.label} onChange={() => toggle(k.id)} />
          ))}
        </CheckGrid>
      </SetRow>
    </div>
    </TileCard>
  )
}
