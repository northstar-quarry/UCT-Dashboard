// Settings > Privacy & data > AI features: the member's yes/no to AI features sending their content to our AI
// providers (App Store 5.1.2(i)). The same decision the one-time sheet records (components/AiConsentSheet.jsx);
// the server enforces it (api/services/ai_consent.py).
import { useEffect, useState } from 'react'
import TileCard from '../../components/TileCard'
import { CheckRow } from './SettingsKit'
import { saveConsent } from '../../lib/aiConsent'

export const TITLE = 'AI features'

export default function AiConsentCard() {
  const [state, setState] = useState(null)
  const [msg, setMsg] = useState('')

  useEffect(() => {
    let live = true
    fetch('/api/ai-consent', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live && d) setState(d) })
      .catch(() => {})
    return () => { live = false }
  }, [])

  if (!state) return null
  const providers = (state.providers || []).map((p) => p.name).join(', ')

  const toggle = async (next) => {
    setMsg('')
    try {
      const d = await saveConsent(next)
      setState((s) => ({ ...s, ...d }))
    } catch {
      setMsg('Could not save. Try again.')
    }
  }

  return (
    <TileCard icon="sparkle" title={TITLE}>
      <CheckRow
        label="Let AI features send my content to our AI providers"
        checked={!!state.granted}
        onChange={toggle}
        testId="ai-consent-row"
      />
      <p>
        {providers ? `Providers: ${providers}. ` : ''}
        When this is off, nothing you write, say or upload is sent to them, and AI features ask before they run.
      </p>
      {msg && <p role="alert">{msg}</p>}
    </TileCard>
  )
}
