import { useEffect, useRef, useState } from 'react'
import { useVoice } from '../../context/VoiceContext'
import UIcon from '../ui/UIcon'
import styles from './TranscriptBubble.module.css'

/**
 * Ephemeral transcript popover above the FloatingOrb.
 *
 * Mode B: shows {You: ..., UCT: ...} for the current one-shot exchange.
 * Mode C: shows the last 2-3 turns of the live conversation (user + assistant), how it stands, and the way to end it.
 *
 * Each assistant turn gets thumbs up/down controls. Thumbs-down opens an
 * inline correction input that POSTs to /api/voice/feedback. The correction
 * gets injected into the assistant's instructions on the next session, so
 * mistakes don't repeat.
 */

function FeedbackButtons({ turnText, sessionId }) {
  const [submitted, setSubmitted] = useState(null) // 'up' | 'down' | 'correction'
  const [showInput, setShowInput] = useState(false)
  const [correction, setCorrection] = useState('')

  const submit = async (rating, correction_text = null) => {
    try {
      await fetch('/api/voice/feedback', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rating, session_id: sessionId, turn_text: turnText,
          correction_text,
        }),
      })
      setSubmitted(correction_text ? 'correction' : rating)
    } catch (e) {
      console.error('[feedback] submit failed', e)
    }
  }

  if (submitted === 'up') return <span className={styles.fbAck}>Thanks</span>
  if (submitted === 'correction') return <span className={styles.fbAck}>Got it</span>
  if (submitted === 'down' && !showInput) return <span className={styles.fbAck}>Noted</span>

  if (showInput) {
    return (
      <div className={styles.fbInputWrap}>
        <label htmlFor="voice-correction-input" className={styles.fbInputLabel}>
          What's the correct answer?
        </label>
        <input
          id="voice-correction-input"
          type="text"
          className={styles.fbInput}
          placeholder="What is the right answer?"
          value={correction}
          autoFocus
          aria-label="Correction text"
          onChange={(e) => setCorrection(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && correction.trim()) {
              submit('down', correction.trim())
              setShowInput(false)
            } else if (e.key === 'Escape') {
              setShowInput(false)
            }
          }}
        />
      </div>
    )
  }

  return (
    <div className={styles.fbButtons} role="group" aria-label="Rate this response">
      <button
        type="button"
        className={styles.fbBtn}
        title="Good answer"
        aria-label="Good answer — thumbs up"
        onClick={() => submit('up')}
      >
        <span aria-hidden="true"><UIcon name="thumbsUp" size={14} gold={false} /></span>
      </button>
      <button
        type="button"
        className={styles.fbBtn}
        title="Bad answer — tell me what was right"
        aria-label="Bad answer — open correction input"
        onClick={() => { setShowInput(true); submit('down') }}
      >
        <span aria-hidden="true"><UIcon name="thumbsDown" size={14} gold={false} /></span>
      </button>
    </div>
  )
}

export default function TranscriptBubble({ onEnd }) {
  const voice = useVoice()
  const [visible, setVisible] = useState(false)
  const bubbleRef = useRef(null)

  useEffect(() => {
    if (!voice.mode) {
      setVisible(false)
      return
    }
    const active = voice.status !== 'idle' && voice.status !== 'error'
    if (active) {
      setVisible(true)
      return
    }
    // Keep the last exchange readable after the session ends — was 2s, which
    // erased the spoken answer before the trader could read it.
    const t = setTimeout(() => setVisible(false), 15000)
    return () => clearTimeout(t)
  }, [voice.mode, voice.status])

  // Auto-scroll to the newest turn so the latest reply is always in view.
  useEffect(() => {
    const el = bubbleRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [visible, voice.rollingTranscript, voice.partialAssistant, voice.narration, voice.transcript])

  // Only a talk has words here: while something is read aloud (mode 'a') this stood over the page as an empty box.
  if (!visible || (voice.mode !== 'b' && voice.mode !== 'c')) return null

  if (voice.mode === 'b') {
    return (
      <div ref={bubbleRef} className={styles.bubble} role="status" aria-live="polite">
        {voice.status === 'listening' && <div className={styles.state}>Listening…</div>}
        {voice.status === 'thinking' && !voice.transcript && <div className={styles.state}>Thinking…</div>}
        {voice.transcript && (
          <div className={styles.you}>
            <span className={styles.tag}>You:</span> {voice.transcript}
          </div>
        )}
        {voice.narration && (
          <div className={styles.assistant}>
            <span className={styles.tag}>UCT:</span> {voice.narration}
            <FeedbackButtons turnText={voice.narration} sessionId={null} />
          </div>
        )}
      </div>
    )
  }

  // Mode C — rolling conversation. The microphone is open, so this stands there from the first moment to the last, with the way to
  // end it: the Compass that also ends it can be hidden, or lie under a window. A talk that broke off has a notice in this place.
  if (voice.status === 'idle' || voice.status === 'error') return null
  const recent = voice.rollingTranscript?.slice(-6) || []
  const speaking = voice.partialAssistant && voice.status === 'speaking_assistant'
  return (
    <div className={`${styles.bubble} ${styles.talk}`} role="group" aria-label="Talk with Compass">
      <div className={styles.head}>
        <span className={styles.state}>{voice.status === 'connecting' ? 'Connecting…' : speaking ? 'Speaking…' : 'Listening…'}</span>
        <button type="button" className={styles.end} aria-label="End the talk" onClick={onEnd}>End</button>
      </div>
      <div ref={bubbleRef} className={styles.turns} aria-live="polite">
        {recent.map((turn, i) => (
          <div key={i} className={turn.role === 'user' ? styles.you : styles.assistant}>
            <span className={styles.tag}>{turn.role === 'user' ? 'You:' : 'UCT:'}</span> {turn.text}
            {turn.role === 'assistant' && (
              <FeedbackButtons turnText={turn.text} sessionId={voice.realtimeSessionId} />
            )}
          </div>
        ))}
        {speaking && (
          <div className={styles.assistant}>
            <span className={styles.tag}>UCT:</span> {voice.partialAssistant}<span className={styles.cursor}>▍</span>
          </div>
        )}
      </div>
    </div>
  )
}
