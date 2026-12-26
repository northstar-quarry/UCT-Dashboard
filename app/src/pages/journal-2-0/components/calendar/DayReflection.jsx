/**
 * Day reflection — three timed narrative sections (Pre-market Prep /
 * Mid-day Review / Post-market Recap) plus a legacy General Notes
 * catch-all. Each section has its own collapsible card + debounced
 * auto-save (1.5s) and immediate save-on-blur.
 *
 * ⛔ A section saves ONLY its own field; the server keeps every field a save leaves out. It used to send all six,
 * so a page left open on one device put its old copy of the other five over what another device had written since.
 * ⛔ Words not saved yet are the member's: nothing read from the server replaces them, and leaving the page (or the
 * app, on a phone) inside the autosave wait saves them. The page gives each date its own copy (`key={date}`).
 */

import { useEffect, useRef, useState } from 'react'
import styles from './DayReflection.module.css'
import VoiceInputButton from '../VoiceInputButton'
import CompassAssistButton from '../../../../components/voice/CompassAssistButton'
import UIcon from '../../../../components/ui/UIcon'
import Textarea from '../../../../components/ui/Textarea'
import { useReloadHold, useFieldsSaved } from '../../../../lib/useReloadHold'

const AUTOSAVE_DEBOUNCE_MS = 1500

const SECTIONS = [
  { key: 'prepNotes', label: 'Pre-market prep', icon: 'document',
    placeholder: "Watchlist, catalysts, key levels, plan for the day…" },
  { key: 'midDayNotes', label: 'Mid-day review', icon: 'search',
    placeholder: "How's the plan going? Deviations? Emotional state?" },
  { key: 'recapNotes', label: 'Post-market recap', icon: 'breadth',
    placeholder: "What worked? What didn't? Carries over to tomorrow?" },
  { key: 'notes', label: 'General notes', icon: 'edit',
    placeholder: "Anything else?" },
]

export default function DayReflection({
  initialNotes = '',
  initialPrep = '',
  initialMidDay = '',
  initialRecap = '',
  onSave,
  optionsActivity = '',
  date = '',
}) {
  return (
    <div className={styles.stack}>
      {SECTIONS.map((s) => (
        <Section
          key={s.key}
          sectionKey={s.key}
          label={s.label}
          icon={s.icon}
          placeholder={s.placeholder}
          initialValue={
            s.key === 'notes' ? initialNotes :
            s.key === 'prepNotes' ? initialPrep :
            s.key === 'midDayNotes' ? initialMidDay :
            initialRecap
          }
          onSave={onSave}
          suggestion={s.key === 'recapNotes' ? optionsActivity : ''}
          date={date}
        />
      ))}
    </div>
  )
}

function Section({
  sectionKey, label, icon, placeholder, initialValue, onSave,
  suggestion = '',
  date = '',
}) {
  const [text, setText] = useState(initialValue)
  const [open, setOpen] = useState(() => Boolean(initialValue && initialValue.length > 0))
  const [status, setStatus] = useState('idle') // idle | typing | saving | saved | error
  // its debounce is cancelled on unmount: the quiet reload (lib/quietReload.js) waits until the words are saved
  useReloadHold(status === 'typing' || status === 'saving', 'a day reflection')
  // ...and once the words are saved (or back to what was saved), its textarea stops holding (the generic hold)
  const sectionRef = useRef(null)
  useFieldsSaved(sectionRef, status === 'saved' || status === 'idle')
  const lastSavedRef = useRef(initialValue)
  const textRef = useRef(initialValue)      // what the box holds now, for the timers and the leave handlers
  const sendingRef = useRef(null)           // the words on their way to the server
  const debounceRef = useRef(null)

  useEffect(() => {
    if (textRef.current !== lastSavedRef.current) return      // unsaved words stay (a failed save re-reads the day)
    textRef.current = initialValue
    setText(initialValue)
    lastSavedRef.current = initialValue
    setStatus('idle')
    if (initialValue && initialValue.length > 0) setOpen(true)
  }, [initialValue])

  const triggerSave = async (nextText) => {
    if (nextText === lastSavedRef.current) {
      setStatus((s) => (s === 'typing' ? 'idle' : s))         // typed back to what was saved: nothing left to save
      return
    }
    setStatus('saving')
    sendingRef.current = nextText
    const ok = await onSave({ [sectionKey]: nextText })
    if (sendingRef.current === nextText) sendingRef.current = null
    if (ok) {
      lastSavedRef.current = nextText
      if (textRef.current !== nextText) { setStatus('typing'); return }    // typed on meanwhile: its own save is coming
      setStatus('saved')
      setTimeout(() => setStatus((s) => (s === 'saved' ? 'idle' : s)), 2000)
    } else {
      setStatus('error')
    }
  }

  const change = (next) => {
    textRef.current = next
    setText(next)
    setStatus('typing')
    clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => saveRef.current(next), AUTOSAVE_DEBOUNCE_MS)
  }

  // The words still waiting, saved now: on blur, when the app goes to the background, and when the page is left.
  const flush = () => {
    clearTimeout(debounceRef.current)
    if (textRef.current !== sendingRef.current) triggerSave(textRef.current)
  }
  const saveRef = useRef(triggerSave)
  const flushRef = useRef(flush)
  useEffect(() => { saveRef.current = triggerSave; flushRef.current = flush })
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flushRef.current() }
    document.addEventListener('visibilitychange', onHide)
    return () => { document.removeEventListener('visibilitychange', onHide); flushRef.current() }
  }, [])

  const indicator =
    status === 'error' ? <span className={styles.error}>· couldn't save</span>
    : status === 'saving' ? <span className={styles.muted}>· saving…</span>
    : status === 'saved'  ? <span className={styles.saved}>· saved</span>
    : status === 'typing' ? <span className={styles.muted}>· unsaved</span>
    : null

  const preview = text.trim().split('\n')[0].slice(0, 80)

  return (
    <section ref={sectionRef} className={`${styles.section} ${open ? styles.open : ''}`}>
      <button
        type="button"
        className={styles.header}
        onClick={() => setOpen((x) => !x)}
        aria-expanded={open}
      >
        <span className={styles.chev}>{open ? '▼' : '▶'}</span>
        <span className={styles.icon}><UIcon name={icon} size={14} gold={false} /></span>
        <span className={styles.title}>{label}</span>
        {!open && preview && (
          <span className={styles.preview}>{preview}{text.length > 80 ? '…' : ''}</span>
        )}
        <span className={styles.status}>{indicator}</span>
      </button>
      {open && (
        <div className={styles.body}>
          {/* hintInFlow: the first-run tip floats above the mic otherwise, and this card cut it in half */}
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
            <VoiceInputButton
              hintInFlow
              onTranscript={(spoken) => change(textRef.current ? `${textRef.current} ${spoken}` : spoken)}
            />
            <CompassAssistButton
              className={styles.assist}
              pageHint={`Daily Notes · ${label}${date ? ` · ${date}` : ''}`}
            />
            {suggestion && !text.includes(suggestion.slice(0, 20)) && (
              <button
                type="button"
                className={styles.suggestBtn}
                onClick={() => change(text ? `${suggestion}\n\n${text}` : suggestion)}
                title="Prepend an auto-generated summary of today's options activity"
              >
                <UIcon name="sparkle" size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />Insert today's options summary
              </button>
            )}
          </div>
          <Textarea aria-label={label}
            className={styles.textarea}
            value={text}
            onChange={(e) => change(e.target.value)}
            onBlur={flush}
            placeholder={placeholder}
            rows={6}
            maxLength={10000}
            spellCheck="true"
          />
          <p className={styles.charCount}>
            {text.length} / 10,000
          </p>
        </div>
      )}
    </section>
  )
}
