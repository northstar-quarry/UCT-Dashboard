// Settings > Privacy & data > "Pick up where you left off" (Lane Y4, owner D5 2026-12-20): the member's yes/no to
// recording their last places so their other devices can offer them back. On by default (D5: yes, with an opt-out).
// Off stops recording AND deletes every place kept (api/services/member_places.py). Places are kept 30 days.
import { useEffect, useState } from 'react'
import TileCard from '../../components/TileCard'
import { CheckRow } from './SettingsKit'
import { PLACES_SETTINGS_URL, resumePlaceRecording, stopPlaceRecording } from '../../lib/places'
import SendToPhoneNote from './SendToPhoneNote'

export const TITLE = 'Pick up where you left off'

export default function PlacesCard() {
  const [state, setState] = useState(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  useEffect(() => {
    let live = true
    fetch(PLACES_SETTINGS_URL, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live && d) setState(d) })
      .catch(() => {})
    return () => { live = false }
  }, [])

  if (!state) return null
  const days = state.retention_days || 30

  const toggle = async (next) => {
    setMsg('')
    setBusy(true)
    try {
      const r = await fetch(PLACES_SETTINGS_URL, {
        method: 'PUT', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: next }),
      })
      if (!r.ok) throw new Error('save')
      const d = await r.json()
      setState((s) => ({ ...s, ...d }))
      if (d.enabled) resumePlaceRecording()
      else stopPlaceRecording()
      if (!d.enabled) setMsg('Turned off. The places we kept are deleted.')
    } catch {
      setMsg('Could not save. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <TileCard icon="clock" title={TITLE}>
      <CheckRow
        label="Show what I was viewing on my other devices"
        checked={!!state.enabled}
        busy={busy}
        onChange={toggle}
        testId="places-row"
      />
      <p>
        UCT keeps your last places (the page, a chart&rsquo;s symbol and timeframe, the Wire section) for {days} days,
        so Today on your other devices can open them again. Only you see them. Turning this off stops it and deletes
        what is kept.
      </p>
      {msg && <p role="status">{msg}</p>}
      {/* Lane P (X8): the other way between devices, and the one place that says how to connect a phone for it. */}
      <SendToPhoneNote />
    </TileCard>
  )
}
