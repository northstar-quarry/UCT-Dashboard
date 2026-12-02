// app/src/components/chart/builder/studio/MicButton.jsx
//
// ─── ⭐ SAY IT INSTEAD OF TYPING IT (2026-12-02, UI part 2) ────────────────────────────────────────────
//
// The browser's own speech recognition (the Web Speech API: Chrome, Edge, Safari). Nothing leaves for UCT's servers
// and nothing is sent to the assistant: the words land in the box, and the member reads them and presses Send.
//
// ⛔ NEVER A BROKEN BUTTON. Where the browser has no recognition the button is not rendered at all. Where the member
// refuses the microphone, the press says so in one line and the button stays usable for the next try.

import { useCallback, useEffect, useRef, useState } from 'react'
import styles from './IndicatorStudio.module.css'

/** The browser's recognition constructor, or null where there is none. */
export function speechRecognitionCtor(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return null
  const C = win.SpeechRecognition || win.webkitSpeechRecognition
  return typeof C === 'function' ? C : null
}

/** "show me" + "when it gaps" → "show me when it gaps" (one space, never two). */
export const joinWords = (a, b) => [String(a || '').replace(/\s+$/, ''), String(b || '').trim()].filter(Boolean).join(' ')

const PROBLEM_WORDS = Object.freeze({
  'not-allowed': 'The microphone is blocked for this site. Allow it in the browser to talk.',
  'service-not-allowed': 'The microphone is blocked for this site. Allow it in the browser to talk.',
  'no-speech': 'I did not hear anything. Press the microphone and talk.',
  'audio-capture': 'No microphone was found.',
  network: 'Speech recognition needs a connection. Type it instead.',
})

export default function MicButton({ value, onChange, disabled = false, Ctor = speechRecognitionCtor() }) {
  const [listening, setListening] = useState(false)
  const [problem, setProblem] = useState(null)
  const recRef = useRef(null)
  const baseRef = useRef('')
  const valueRef = useRef(value)
  valueRef.current = value
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const stop = useCallback(() => {
    const r = recRef.current
    recRef.current = null
    setListening(false)
    if (r) { try { r.stop() } catch { /* already stopped */ } }
  }, [])
  useEffect(() => () => { const r = recRef.current; recRef.current = null; if (r) { try { r.abort() } catch { /* gone */ } } }, [])
  useEffect(() => { if (disabled && recRef.current) stop() }, [disabled, stop])

  const start = useCallback(() => {
    if (!Ctor) return
    setProblem(null)
    let rec
    try { rec = new Ctor() } catch { setProblem('Speech recognition could not start here. Type it instead.'); return }
    rec.continuous = true
    rec.interimResults = true
    rec.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US'
    baseRef.current = valueRef.current || ''
    rec.onresult = (e) => {
      let finals = ''
      let interim = ''
      for (let i = 0; i < e.results.length; i += 1) {
        const r = e.results[i]
        const text = r && r[0] ? r[0].transcript : ''
        if (r.isFinal) finals = joinWords(finals, text)
        else interim = joinWords(interim, text)
      }
      onChangeRef.current?.(joinWords(joinWords(baseRef.current, finals), interim))
    }
    rec.onerror = (e) => {
      const code = e && e.error
      if (code && code !== 'aborted') setProblem(PROBLEM_WORDS[code] || 'Speech recognition stopped. Type it instead.')
    }
    rec.onend = () => { if (recRef.current === rec) { recRef.current = null; setListening(false) } }
    recRef.current = rec
    try { rec.start(); setListening(true) } catch { recRef.current = null; setProblem('Speech recognition could not start here. Type it instead.') }
  }, [Ctor])

  if (!Ctor) return null
  return (
    <>
      <button type="button" className={listening ? `${styles.mic} ${styles.micOn}` : styles.mic}
        data-testid="create-indicator-mic" aria-pressed={listening} disabled={disabled}
        aria-label={listening ? 'Stop listening' : 'Say your idea out loud'} title={listening ? 'Stop listening' : 'Talk instead of typing'}
        onClick={() => (listening ? stop() : start())}>
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
          <path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z" />
        </svg>
      </button>
      {listening && <span className={styles.srOnly} role="status">Listening. Talk, then press the microphone again.</span>}
      {problem && <p className={styles.micProblem} role="alert" data-testid="create-indicator-mic-problem">{problem}</p>}
    </>
  )
}
