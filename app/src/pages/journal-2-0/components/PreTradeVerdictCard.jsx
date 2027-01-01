/**
 * What Compass says of a trade before it is made: its verdict in a word, why, and what it weighed when that is asked for.
 *
 * Props:
 *   verdict: null | { label: 'GO'|'HOLD'|'SKIP'|'ERROR', paragraph: string, factors: string[], source?: 'llm'|'hard_check' }
 *   isLoading: bool
 *   error?: string — a sentence for the member (hooks/usePreTradeVerdict.js)
 *
 * 'ERROR' is no verdict but a reason why there is none (the account has no size yet): it has no word. A 'hard_check' (a
 * limit, a muted setup) is one fact, and the text is that fact: nothing more is listed under it.
 */
import { useEffect, useMemo, useRef, useContext } from 'react'
import { VoiceContext } from '../../../context/VoiceContext'
import UIcon from '../../../components/ui/UIcon'
import { plainWords, renderInline, renderMarkdown } from '../lib/coachMarkdown'
import styles from './CoachNote.module.css'

const WORDS = { GO: 'Go', HOLD: 'Hold', SKIP: 'Skip' }
// What the server lists when it could not read the model's answer: true of the answer, not of the trade.
const NOT_A_FACTOR = /^LLM response/

export default function PreTradeVerdictCard({ verdict, isLoading, error }) {
  const text = useMemo(() => renderMarkdown(verdict?.paragraph || ''), [verdict?.paragraph])
  const voice = useContext(VoiceContext)
  const spokenForRef = useRef(null)

  // P5-I: When a fresh verdict lands AND proactive_speak is ON, read the
  // label + paragraph aloud. One-shot per verdict — spokenForRef avoids
  // repeats on re-renders.
  useEffect(() => {
    if (!voice) return
    if (!verdict || !verdict.label || !verdict.paragraph) return
    const id = `${verdict.label}-${(verdict.paragraph || '').slice(0, 40)}`
    if (spokenForRef.current === id) return
    spokenForRef.current = id

    let cancelled = false
    const run = async () => {
      // Snapshot the playback generation BEFORE the async TTS fetch: if the user
      // stops (or another read starts) while this is in flight, playWhenCurrent
      // below no-ops instead of starting audio they already cancelled.
      const _playGen = voice.getPlayGen()
      try {
        const settingsResp = await fetch('/api/voice/settings', {
          credentials: 'include',
        })
        if (!settingsResp.ok) return
        const settings = await settingsResp.json()
        if (!settings.proactive_speak || !settings.enabled) return

        // Don't talk over anything else
        if (voice.status === 'playing' || voice.status === 'loading') return
        if (voice.mode === 'c'
            && voice.status !== 'idle'
            && voice.status !== 'error') return

        // Urgent variant for refusals: distinct prefix + 10% faster delivery
        // (still well inside [0.5, 2.0]). HOLD gets a softer prefix at normal
        // speed. GO stays neutral.
        let prefix
        let speed
        if (verdict.label === 'SKIP') {
          prefix = 'Hold up. Compass says skip.'
          speed = 1.1
        } else if (verdict.label === 'HOLD') {
          prefix = 'Heads up. Compass says hold.'
          speed = undefined
        } else {
          prefix = verdict.label === 'GO' ? 'Compass says go.' : ''
          speed = undefined
        }
        const ttsBody = { text: `${prefix} ${plainWords(verdict.paragraph)}`.trim() }
        if (speed !== undefined) ttsBody.speed = speed
        const ttsResp = await fetch('/api/voice/tts', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(ttsBody),
        })
        if (!ttsResp.ok || cancelled) return
        const blob = await ttsResp.blob()
        const url = URL.createObjectURL(blob)
        if (cancelled) {
          URL.revokeObjectURL(url)
          return
        }
        await voice.playWhenCurrent(_playGen, {
          url,
          trackId: `compass-verdict-${id}`,
          trackLabel: WORDS[verdict.label] ? `Compass: ${WORDS[verdict.label]}` : 'Compass',
        })
      } catch { /* swallow */ }
    }
    run()
    return () => { cancelled = true }
  }, [verdict, voice])

  if (isLoading) return <p className={styles.note} role="status">Compass is thinking…</p>
  if (error) return <p className={styles.note} role="alert">{error}</p>
  if (!verdict) return null

  const word = WORDS[verdict.label]
  const factors = !word || verdict.source === 'hard_check' ? [] : (verdict.factors || []).map(plainWords).filter((f) => f && !NOT_A_FACTOR.test(f))
  return (
    <section className={styles.note} aria-label="What Compass says">
      <h3 className={styles.head}><UIcon name="compass" size={14} gold={false} />{word ? <>Compass: <b data-verdict={verdict.label}>{word}</b></> : 'Compass cannot judge this trade yet'}</h3>
      {text}
      {factors.length > 0 && (
        <details className={styles.more}>
          <summary><UIcon name="chevronRight" size={11} gold={false} />What Compass weighed</summary>
          <ul>{factors.map((f) => <li key={f}>{renderInline(f)}</li>)}</ul>      {/* privacy mode hides the amounts in them ("down $250 today") */}
        </details>
      )}
      <p className={styles.small}>For learning, not investment advice. Every trade is your own decision.</p>
    </section>
  )
}
