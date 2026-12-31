/**
 * VoiceInputButton — push-to-talk dictation for any text field.
 *
 * Primary path: MediaRecorder → POST /api/voice/transcribe (OpenAI Whisper).
 * Where a browser cannot record: window.SpeechRecognition (browser-native, free, lower accuracy on tickers/jargon).
 *
 * Props:
 *   onTranscript(text: string): void   — called when a transcript is ready
 *   disabled?: bool
 *   cleanup?: bool                     — request gpt-4o-mini cleanup pass
 *                                        (filler removal, ticker fixes,
 *                                        punctuation). Default true. Only
 *                                        applies to the Whisper path.
 *   inBar?: bool                       — the microphone stands in a bar that slides sideways and cuts off what hangs
 *                                        below it (the note's toolbar): what it says is placed against the window,
 *                                        as that bar's own menus are.
 *
 * What the member said is never dropped without a word. When it cannot be turned into text, the recording is KEPT, a
 * sentence says why (monthly cap, plan, network, a blocked microphone, nothing heard), and Try again / Discard stand
 * under it, with the browser's own speech as a choice they make. ⚰️ Four of the five fields used to throw the audio
 * away and quietly start the browser's speech instead: nothing at all in Firefox.
 *
 * Ref (optional — wave 7 lane H1, ADDITIVE): `{ start(), available }`.
 *   start()   — begin listening exactly as a click on the mic would. Returns
 *               false (and does nothing) when this member cannot dictate here
 *               (unpaid, no browser support, disabled, or already busy), so a
 *               caller can say so instead of failing silently.
 *   available — whether this member and browser can dictate at all.
 * The Notebook's slash "Dictate" item has no button of its own to click; it
 * asks the toolbar mic of ITS editor to start. Every existing caller passes no
 * ref and renders exactly as before (VoiceInputButton.ref.test.jsx rails it).
 */
import { forwardRef, useState, useRef, useEffect, useLayoutEffect, useCallback, useImperativeHandle } from 'react'
import { useIsPaid } from '../../../context/AuthContext'
import { isNotNow } from '../../../lib/aiConsent'
import useKeepOnScreen from '../../../hooks/useKeepOnScreen'
import UIcon from '../../../components/ui/UIcon'
import underButton from '../lib/underButton'
import styles from './VoiceInputButton.module.css'

function getSpeechRecognitionCtor() {
  if (typeof window === 'undefined' && typeof global === 'undefined') return null
  const root = typeof window !== 'undefined' ? window : global
  return root.SpeechRecognition || root.webkitSpeechRecognition || null
}

function hasMediaRecorder() {
  const root = typeof window !== 'undefined' ? window : global
  return !!root.MediaRecorder
    && !!root.navigator?.mediaDevices?.getUserMedia
}

// ── What went wrong, in the member's words ───────────────────────────────────
// Every sentence says WHY and that nothing was added (the kept recording is the
// member's to retry or discard). `/api/voice/transcribe` answers 429 for the
// monthly dictation cap AND for its 60-a-minute rate limit, 402 when the plan
// does not include voice, 400 when voice is off in settings; anything else is
// the server's failure.
const KEPT = 'Nothing was added. Your recording is kept.'
export const FAILURE_SENTENCES = {
  notNow: { sentence: KEPT },      // "Not now" to the question about AI: nothing failed
  cap: { sentence: `You've used this month's dictation. ${KEPT}` },
  rate: { sentence: `Too many dictations in a minute. ${KEPT} Try again in a moment.` },
  plan: { sentence: `Dictation isn't included in your plan. ${KEPT}` },
  disabled: { sentence: `Voice is turned off in your settings. ${KEPT}` },
  network: { sentence: `Couldn't reach the server. ${KEPT}` },
  server: { sentence: `Couldn't transcribe that. ${KEPT}` },
  microphone: { sentence: "Couldn't use the microphone. Allow it for this site in your browser, then try again." },
  silent: { sentence: 'No words were heard. Nothing was added.' },
  speech: { sentence: "The browser couldn't turn that into text. Nothing was added." },
}
// What the browser's own speech answers when it stops early. `aborted` is the member's own Stop.
const SPEECH_FAILURES = { 'not-allowed': 'microphone', 'service-not-allowed': 'microphone', 'audio-capture': 'microphone', 'no-speech': 'silent' }

export function transcribeFailureSentence(status, detail) {
  if (isNotNow(detail)) return FAILURE_SENTENCES.notNow
  const said = String(detail || '').toLowerCase()
  if (status === 429) return said.includes('monthly') ? FAILURE_SENTENCES.cap : FAILURE_SENTENCES.rate
  if (status === 402) return FAILURE_SENTENCES.plan
  if (status === 400 && said.includes('disabled')) return FAILURE_SENTENCES.disabled
  return FAILURE_SENTENCES.server
}

const VoiceInputButton = forwardRef(function VoiceInputButton(
  { onTranscript, disabled = false, className, cleanup = true, inBar = false }, ref,
) {
  const isPaid = useIsPaid()
  const SR = getSpeechRecognitionCtor()
  const whisperAvailable = hasMediaRecorder()
  const webSpeechAvailable = !!SR
  const supported = whisperAvailable || webSpeechAvailable

  const [recording, setRecording] = useState(false)
  const [uploading, setUploading] = useState(false)
  // The sentence on screen, and the recording it is about.
  const [failure, setFailure] = useState(null)
  const heldBlobRef = useRef(null)
  const clearHeld = useCallback(() => {
    heldBlobRef.current = null
    setFailure(null)
  }, [])
  // Whisper path refs
  const mediaRecorderRef = useRef(null)
  const audioChunksRef = useRef([])
  const streamRef = useRef(null)
  // Web Speech path refs
  const recognitionRef = useRef(null)
  const transcriptRef = useRef('')

  const stopRecording = useCallback(() => {
    // Stop MediaRecorder if active
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      try { mediaRecorderRef.current.stop() } catch { /* ignore */ }
    }
    // Stop SpeechRecognition if active
    if (recognitionRef.current) {
      try { recognitionRef.current.stop() } catch { /* ignore */ }
    }
    // Stop mic stream
    if (streamRef.current) {
      try { streamRef.current.getTracks().forEach((t) => t.stop()) } catch { /* ignore */ }
      streamRef.current = null
    }
    setRecording(false)
  }, [])

  useEffect(() => {
    return () => stopRecording()
  }, [stopRecording])

  const startWebSpeech = useCallback(() => {
    if (!SR) return false
    transcriptRef.current = ''
    const r = new SR()
    r.continuous = false
    r.interimResults = true
    r.lang = 'en-US'
    r.onresult = (event) => {
      let finalText = ''
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i]
        if (res.isFinal) finalText += res[0].transcript
      }
      if (finalText) transcriptRef.current += finalText
    }
    let told = false                // an error has said why already; the end comes after it
    r.onerror = (event) => {
      told = true
      stopRecording()
      if (event?.error !== 'aborted') setFailure(FAILURE_SENTENCES[SPEECH_FAILURES[event?.error] || 'speech'])
    }
    r.onend = () => {
      setRecording(false)
      const text = transcriptRef.current.trim()
      if (text) {
        onTranscript?.(text)
        clearHeld()               // the member's words landed; the kept recording is spent
      } else if (!told) setFailure(FAILURE_SENTENCES.silent)
    }
    recognitionRef.current = r
    setRecording(true)
    try { r.start(); return true } catch { setRecording(false); return false }
  }, [SR, onTranscript, stopRecording, clearHeld])

  const uploadAudioToWhisper = useCallback(async (blob) => {
    setUploading(true)
    try {
      const form = new FormData()
      form.append('audio', blob, 'audio.webm')
      form.append('cleanup', cleanup ? 'true' : 'false')
      const resp = await fetch('/api/voice/transcribe', {
        method: 'POST',
        credentials: 'include',
        body: form,
      })
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}))
        heldBlobRef.current = blob
        setFailure(transcribeFailureSentence(resp.status, body?.detail))
        return
      }
      const data = await resp.json()
      const text = (data?.text || '').trim()
      clearHeld()
      if (text) onTranscript?.(text)
      else setFailure(FAILURE_SENTENCES.silent)
    } catch {
      heldBlobRef.current = blob
      setFailure(FAILURE_SENTENCES.network)
    } finally {
      setUploading(false)
    }
  }, [onTranscript, cleanup, clearHeld])

  const startWhisper = useCallback(async () => {
    audioChunksRef.current = []
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      setFailure(FAILURE_SENTENCES.microphone)
      return
    }
    streamRef.current = stream
    let rec
    try {
      rec = new window.MediaRecorder(stream)
    } catch {
      stopRecording()                                       // the microphone's light goes out
      if (!webSpeechAvailable || !startWebSpeech()) setFailure(FAILURE_SENTENCES.speech)
      return
    }
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) audioChunksRef.current.push(e.data)
    }
    rec.onstop = () => {
      const blob = new Blob(audioChunksRef.current, { type: 'audio/webm' })
      audioChunksRef.current = []
      if (streamRef.current) {
        try { streamRef.current.getTracks().forEach((t) => t.stop()) } catch { /* ignore */ }
        streamRef.current = null
      }
      setRecording(false)
      if (blob.size > 0) uploadAudioToWhisper(blob)
      else setFailure(FAILURE_SENTENCES.silent)
    }
    rec.onerror = () => stopRecording()
    mediaRecorderRef.current = rec
    setRecording(true)
    try { rec.start() } catch { stopRecording(); setFailure(FAILURE_SENTENCES.speech) }
  }, [webSpeechAvailable, startWebSpeech, stopRecording, uploadAudioToWhisper])

  const startRecording = useCallback(() => {
    if (!supported || disabled) return
    // A NEW recording replaces a kept one: the member chose to say it again.
    clearHeld()
    if (whisperAvailable) startWhisper()
    else if (webSpeechAvailable) startWebSpeech()
  }, [supported, disabled, clearHeld, whisperAvailable, webSpeechAvailable, startWhisper, startWebSpeech])

  const toggle = useCallback(() => {
    if (recording) stopRecording()
    else startRecording()
  }, [recording, stopRecording, startRecording])

  // Wave 7 lane H1 — the imperative door (see the header). ⛔ It refuses
  // exactly where the button itself would render nothing or refuse a click, so
  // a caller that starts dictation without a click can never start what a
  // click could not.
  const available = Boolean(isPaid && supported)
  useImperativeHandle(ref, () => ({
    available,
    start: () => {
      if (!available || disabled || recording || uploading) return false
      startRecording()
      return true
    },
  }), [available, disabled, recording, uploading, startRecording])

  // The sentence is wider than the microphone it hangs from: it stays inside the window or panel around it, and opens
  // upward where the microphone stands at the foot of one (the Compass chat).
  const showFailure = Boolean(failure) && !recording && !uploading
  const micRef = useRef(null)
  const saidRef = useRef(null)
  // Until 2026-12-31 the note's toolbar cut it off to a strip over its own buttons: nobody could read it.
  const [at, setAt] = useState(null)
  useLayoutEffect(() => { setAt(showFailure && inBar ? underButton(micRef.current, saidRef.current) : null) }, [showFailure, failure, inBar])
  useKeepOnScreen(saidRef, showFailure, micRef, { inside: !inBar })
  // With no recording kept in it, it goes as soon as anything else is touched: in the Compass chat it lies over the field to type in instead.
  useEffect(() => {
    if (!showFailure || heldBlobRef.current) return undefined
    const away = (e) => { if (!saidRef.current?.contains(e.target)) setFailure(null) }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [showFailure, failure])

  // Voice dictation hits the paid Whisper transcription endpoint — hidden
  // entirely for free users (placed after all hooks to respect rules-of-hooks).
  if (!isPaid) return null

  if (!supported) {
    return (
      <button
        type="button"
        aria-label="Voice not supported in this browser"
        title="Voice not supported in this browser (try Chrome or Edge)"
        disabled
        className={className || styles.mic}
      >
        <UIcon name="mic" size={14} gold={false} />
      </button>
    )
  }

  const showStatus = recording || uploading
  const statusText = uploading ? 'Transcribing…' : 'Listening…'
  const retryHeld = () => { if (heldBlobRef.current) uploadAudioToWhisper(heldBlobRef.current) }

  return (
    <span ref={micRef} className={styles.box}>
      <button
        type="button"
        aria-label={recording ? 'Stop voice input' : 'Start voice input'}
        title={recording ? 'Stop' : 'Dictate'}
        onClick={toggle}
        disabled={disabled || uploading}
        // `className`: the host's own button face (the note toolbar), so the mic is one of the row's buttons.
        className={`${className || styles.mic} ${recording ? styles.recording : ''}`}
      >
        {recording ? <UIcon name="noEntry" size={14} gold={false} /> : <UIcon name="mic" size={14} gold={false} />}
      </button>
      {showStatus && (
        <span style={{
          fontSize: 12, color: uploading ? 'var(--set-dim)' : 'var(--set-bad)',
          marginLeft: 6, display: 'inline-flex', alignItems: 'center',
        }}>
          {statusText}
        </span>
      )}
      {showFailure && (
        <span
          ref={saidRef}
          role="alert"
          data-testid="dictation-failure"
          className={`${styles.failed} ${inBar ? styles.placed : ''}`}
          style={at || undefined}
        >
          {failure.sentence}
          <span className={styles.failedActions}>
            {heldBlobRef.current && (
              <button type="button" onClick={retryHeld} className={styles.failedBtn}>Try again</button>
            )}
            {webSpeechAvailable && (
              <button type="button" onClick={() => startWebSpeech()} className={styles.failedBtn}>
                Use browser speech
              </button>
            )}
            <button type="button" onClick={clearHeld} className={styles.failedBtn}>
              {heldBlobRef.current ? 'Discard recording' : 'Dismiss'}
            </button>
          </span>
        </span>
      )}
      <style>{`@keyframes compass-pulse { 0%,100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--error) 60%, transparent); } 50% { box-shadow: 0 0 0 6px transparent; } }`}</style>
    </span>
  )
})

export default VoiceInputButton
