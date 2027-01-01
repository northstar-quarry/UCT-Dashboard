/**
 * The day's notes: before the open, mid-day, after the close, and a general one. Four folds in one card; one with words in
 * it opens by itself, as does the plan of a day to come. Each saves itself 1.5 s after the last key, and on leaving the box.
 *
 * ⛔ A box saves ONLY its own field; the server keeps every field a save leaves out. It used to send all six,
 * so a page left open on one device put its old copy of the other five over what another device had written since.
 * ⛔ Words not saved yet are the member's: nothing read from the server replaces them, and leaving the page (or the
 * app, on a phone) inside the autosave wait saves them. The page gives each date its own copy (`key={date}`).
 */

import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Link } from 'react-router-dom'
import styles from './DayReflection.module.css'
import p from '../pageParts.module.css'
import VoiceInputButton from '../VoiceInputButton'
import CompassAssistButton from '../../../../components/voice/CompassAssistButton'
import UIcon from '../../../../components/ui/UIcon'
import Textarea from '../../../../components/ui/Textarea'
import { useReloadHold, useFieldsSaved } from '../../../../lib/useReloadHold'

const AUTOSAVE_DEBOUNCE_MS = 1500
const MAX_CHARS = 10000

const SECTIONS = [
  { key: 'prepNotes', from: 'initialPrep', label: 'Pre-market prep', placeholder: 'Watchlist, catalysts, key levels, plan for the day' },
  { key: 'midDayNotes', from: 'initialMidDay', label: 'Mid-day review', placeholder: 'How is the plan going? What changed, and how do you feel?' },
  { key: 'recapNotes', from: 'initialRecap', label: 'Post-market recap', placeholder: 'What worked, what didn’t, and what carries over to tomorrow?' },
  { key: 'notes', from: 'initialNotes', label: 'General notes', placeholder: 'Anything else' },
]

/** The Notebook's note for the day in a few words: the name the member gave it (its own is the date), else its first line that is no heading. */
function noteWords({ title, lines }, date) {
  if (title && !title.startsWith(date)) return title
  return (lines?.find((l) => l.kind !== 'heading') ?? lines?.[0])?.text
}

/** @param {{id: string, title?: string, lines?: Array}|null} [dailyNote] - the Notebook's note for this day (hooks/useDailyNote.js). It is kept
 *  apart from the boxes here, so a line opens it: until 2026-12-31 what was written there was not to be seen on this page. */
export default function DayReflection({ onSave, optionsActivity = '', date = '', toCome = false, dailyNote = null, ...initial }) {
  const [writing, setWriting] = useState(null)   // the box written in last: it alone shows the microphone and Assist
  return (
    <div className={`${p.card} ${styles.notes}`}>
      {dailyNote && (
        <div className={styles.note}>
          <Link className={styles.fold} to={`/journal?j2tab=notebook&note=${encodeURIComponent(dailyNote.id)}`}>
            <UIcon name="journal" size={13} gold={false} />
            <span className={styles.label}>Your note for this day</span>{' '}
            <span className={styles.first}>{noteWords(dailyNote, date)}</span>
          </Link>
        </div>
      )}
      {SECTIONS.map((s) => (
        <Section
          key={s.key}
          sectionKey={s.key}
          label={s.label}
          placeholder={s.placeholder}
          initialValue={initial[s.from] ?? ''}
          startOpen={toCome && s.key === 'prepNotes'}
          onSave={onSave}
          suggestion={s.key === 'recapNotes' ? optionsActivity : ''}
          date={date}
          writing={writing === s.key}
          onWriting={() => setWriting(s.key)}
        />
      ))}
    </div>
  )
}

function Section({ sectionKey, label, placeholder, initialValue, startOpen, onSave, suggestion, date, writing, onWriting }) {
  const [text, setText] = useState(initialValue)
  const [open, setOpen] = useState(() => Boolean(initialValue) || startOpen)
  const [used, setUsed] = useState(false)    // written in once: its tools stay, so a recording that runs is never cut off
  const [status, setStatus] = useState('idle') // idle | typing | saving | saved | error
  // its debounce is cancelled on unmount: the quiet reload (lib/quietReload.js) waits until the words are saved
  useReloadHold(status === 'typing' || status === 'saving', 'a day reflection')
  // ...and once the words are saved (or back to what was saved), its textarea stops holding (the generic hold)
  const sectionRef = useRef(null)
  useFieldsSaved(sectionRef, status === 'saved' || status === 'idle')
  const boxRef = useRef(null)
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
    if (initialValue) setOpen(true)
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

  // An empty box that is opened is about to be written in: the caret goes there, inside the press (an iPhone brings its
  // keyboard up only then). One with words in it is opened to be read.
  const toggle = () => {
    flushSync(() => setOpen(!open))
    if (!open && !textRef.current) boxRef.current?.focus()
  }

  const word = { typing: 'Unsaved', saving: 'Saving…', saved: 'Saved', error: open ? '' : 'Not saved' }[status]
  const firstLine = text.trim().split('\n')[0]

  return (
    <section ref={sectionRef} className={styles.note}>
      <h2 className={styles.head}>
        <button type="button" className={styles.fold} onClick={toggle} aria-expanded={open}>
          <UIcon name="chevronRight" size={13} gold={false} />
          <span className={styles.label}>{label}</span>
          {!open && firstLine && <span className={styles.first}>{firstLine}</span>}
          {word && <span className={styles.status} data-bad={status === 'error' ? '' : undefined}>{word}</span>}
        </button>
      </h2>
      {open && (
        <div className={styles.body}>
          <div className={styles.field}>
            <Textarea aria-label={label}
              ref={boxRef}
              className={styles.words}
              value={text}
              onChange={(e) => change(e.target.value)}
              onFocus={() => { setUsed(true); onWriting() }}
              onBlur={flush}
              placeholder={placeholder}
              rows={Math.min(20, Math.max(3, text.split('\n').length + 1))}
              maxLength={MAX_CHARS}
              spellCheck="true"
            />
            <div className={styles.tools} data-on={writing ? '' : undefined}>
              {used && (
                <>
                  <VoiceInputButton
                    className={styles.tool}
                    onTranscript={(spoken) => change(textRef.current ? `${textRef.current} ${spoken}` : spoken)}
                  />
                  <CompassAssistButton
                    className={styles.tool}
                    pageHint={`Daily Notes · ${label}${date ? ` · ${date}` : ''}`}
                  />
                  {suggestion && !text.includes(suggestion.slice(0, 20)) && (
                    <button type="button" className={styles.tool} onClick={() => change(text ? `${suggestion}\n\n${text}` : suggestion)}>
                      Add the day’s option trades
                    </button>
                  )}
                </>
              )}
              {text.length > MAX_CHARS * 0.9 && <span className={styles.count}>{text.length.toLocaleString('en-US')} of 10,000 characters</span>}
            </div>
          </div>
          {status === 'error' && (
            <p className={p.wrong} role="alert">
              Couldn’t save this note. Your words are still here.{' '}
              <button type="button" className={p.link} onClick={flush}>Try again</button>
            </p>
          )}
        </div>
      )}
    </section>
  )
}
