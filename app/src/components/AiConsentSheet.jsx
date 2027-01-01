// The one-time AI consent sheet (App Store 5.1.2(i)). Opened by lib/aiConsent.js when the server answers an AI
// request with 428 `ai_consent_required`. Names every provider and what goes to each (the list comes from the
// server, api/services/ai_consent.PROVIDERS, so the sheet and the policy cannot drift), then records the decision.
// Turning it off later: Settings > Privacy & data > AI features.
import { useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import Sheet from './mobile/Sheet'
import { currentRequest, saveConsent, settleConsent, subscribe } from '../lib/aiConsent'
import styles from './AiConsentSheet.module.css'

export const FALLBACK_PROVIDERS = [
  { name: 'Anthropic', what: 'Your questions and the notes, journal entries, trades, scripts or images the AI feature needs to answer.' },
  { name: 'OpenAI', what: 'Voice: what you record or dictate, voice conversations, read-aloud, and text used for search.' },
  { name: 'Perplexity', what: 'Web research questions.' },
]

// It can be asked from inside any window (a form of the Journal stands at 8800, a chart read from a picture at 9500), and it is mounted at
// the root, where a Sheet cannot see what it was asked from: until 2026-12-31 it opened behind them, and they no longer answered.
const OVER_EVERY_WINDOW = 9990

export default function AiConsentSheet() {
  const req = useSyncExternalStore(subscribe, currentRequest, () => null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!req) return null
  const providers = Array.isArray(req.providers) && req.providers.length ? req.providers : FALLBACK_PROVIDERS

  const decline = () => {
    setError('')
    settleConsent(false)
  }
  const allow = async () => {
    setBusy(true)
    setError('')
    try {
      await saveConsent(true)
      settleConsent(true)
    } catch {
      setError('Could not save your choice. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open onClose={decline} variant="auto" title="Allow AI features to use your content?" labelledByTitle maxWidth={520}
      zIndex={OVER_EVERY_WINDOW}
      footer={(
        <div className={styles.actions}>
          <button type="button" className={styles.secondary} onClick={decline} disabled={busy} data-testid="ai-consent-decline">Not now</button>
          <button type="button" className={styles.primary} onClick={allow} disabled={busy} data-testid="ai-consent-allow">{busy ? 'Saving…' : 'Allow'}</button>
        </div>
      )}>
      <div className={styles.body} data-testid="ai-consent-sheet">
        <p>
          To answer you, UCT's AI features send what you ask, and the content they need for it, to these AI
          providers:
        </p>
        <ul className={styles.providers}>
          {providers.map((p) => (
            <li key={p.name}><strong>{p.name}</strong>: {p.what}</li>
          ))}
        </ul>
        <p className={styles.note}>
          Nothing is sent until you allow it. Choosing "Not now" sends nothing; the rest of UCT keeps working. You can
          turn this off any time in Settings &gt; Privacy &amp; data. Details in our <Link to="/privacy" onClick={decline}>Privacy Policy</Link>.
        </p>
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
    </Sheet>
  )
}
