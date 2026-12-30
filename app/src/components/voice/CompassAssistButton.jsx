/**
 * CompassAssistButton — 🧭 button that opens a full Realtime voice
 * conversation with Compass, pre-loaded with a surface-specific page hint.
 *
 * Drop this next to a text field, pass `pageHint` describing what the user
 * is looking at, and Compass will speak with that context in mind. Reuses
 * the existing useRealtimeSession + VoiceContext infrastructure — no new
 * backend code. Renders null when no VoiceProvider is mounted (e.g. in
 * component tests rendered without the app shell).
 *
 * Props:
 *   pageHint: string           — describes the current surface/field for Compass
 *   disabled?: bool
 *   label?: string             — button text (default '🧭 Assist')
 *   className?: string         — the caller's own look; replaces the gold-outlined default style
 *   ariaLabel?: string         — accessible name override. Pass it when `label`
 *                                is custom text, so the name CONTAINS the visible
 *                                words (WCAG 2.5.3); omitted = the old name.
 *
 * Example:
 *   <CompassAssistButton pageHint="Daily Notes · eod_recap field" />
 */
import { useContext, useCallback } from 'react'
import { VoiceContext, setVoicePageHint } from '../../context/VoiceContext'
import useRealtimeSession from '../../hooks/useRealtimeSession'
import { useIsPaid } from '../../context/AuthContext'
import UIcon from '../ui/UIcon'

const DEFAULT_LABEL = <><UIcon name="compass" size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />Assist</>

const END_LABEL = <><UIcon name="x" size={13} gold={false} style={{ verticalAlign: '-2px', marginRight: 5 }} />End the talk</>

export default function CompassAssistButton({ pageHint, disabled = false, label = DEFAULT_LABEL, ariaLabel = null, className = '' }) {
  const isPaid = useIsPaid()
  const voice = useContext(VoiceContext)
  // Voice/Compass is a paid, API-cost feature — hidden entirely for free users.
  if (!isPaid) return null
  if (!voice) return null
  return (
    <CompassAssistInner pageHint={pageHint} disabled={disabled} label={label} ariaLabel={ariaLabel} className={className}
      live={voice.mode === 'c' && voice.status !== 'idle' && voice.status !== 'error'} />
  )
}

/**
 * Inner — only mounts inside a VoiceProvider, so useRealtimeSession (which
 * calls useVoice and would throw without a provider) is safe here.
 */
function CompassAssistInner({ pageHint, disabled, label, ariaLabel, className, live }) {
  const { connect, disconnect } = useRealtimeSession()
  // While a talk runs this is the button that ends it, and says so: inside a window the Compass and the talk's own box lie under
  // the scrim. (It ended the talk before too, under the name "Talk to Compass".)
  const onClick = useCallback(() => {
    if (live) { disconnect(); return }
    if (pageHint) setVoicePageHint(pageHint)
    connect('compass')
  }, [connect, disconnect, live, pageHint])

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled && !live}
      title={live ? 'End the talk' : pageHint
        ? `Talk to Compass about: ${pageHint}`
        : 'Talk to Compass'}
      aria-label={live ? 'End the talk' : ariaLabel || `Talk to Compass${pageHint ? ` about ${pageHint}` : ''}`}
      // A caller with its own look (the chart's UCT Signature chip menu) passes `className` and the
      // gold-outlined default style steps aside; every other caller keeps it unchanged.
      className={className || undefined}
      style={className ? undefined : {
        padding: '4px 10px', fontSize: 11, fontWeight: 600,
        background: 'transparent',
        color: 'var(--ut-gold, #c9a84c)',
        border: '1px solid var(--ut-gold, #c9a84c)',
        borderRadius: 4,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.4 : 1,
      }}
    >
      {live ? END_LABEL : label}
    </button>
  )
}
