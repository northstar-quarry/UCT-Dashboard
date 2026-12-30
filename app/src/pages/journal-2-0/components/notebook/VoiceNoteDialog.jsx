import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import useVoiceRecorder, { NO_RECORDER_SENTENCE, canRecord, clockLabel } from '../../lib/useVoiceRecorder'
import {
  ACCEPTED_AUDIO, MAX_RECORD_SECONDS, MAX_UPLOAD_BYTES, NO_SUMMARY_SENTENCE, VOICE_NOTE_LOCKED_SENTENCE,
  createVoiceNote, dayLabel, defaultVoiceNoteTitle, discardVoiceJob, fetchVoiceStatus,
  hasAiSections, listDeskSessions, sourceLabel, summarizeDeskSession, summarizeVoiceJob,
  transcribeRecording, transcriptParagraphs,
} from '../../lib/voiceNote'
import plainReason from '../../lib/plainReason'
import { useReloadHold } from '../../../../lib/useReloadHold'
import ConfirmModal from '../ConfirmModal'
import LoadFailed from '../LoadFailed'
import { CancelButton, ChoiceField, FormWindow, MainButton, PlainButton, TextField } from '../formParts'
import f from '../formParts.module.css'
import RowFold from './RowFold'
import styles from './VoiceNoteDialog.module.css'

/**
 * Wave 11 lane 11A — turn speech into a finished note.
 *
 * Three sources (record in the browser, upload a file, a Desk session that already
 * has a transcript) reach one preview. ⛔ NOTHING IS WRITTEN UNTIL THE MEMBER
 * SAVES: the preview shows the AI-written summary under its label, the tickers,
 * the action items and the transcript, with an editable title, and only "Save as
 * a new note" / "Add to this note" writes anything.
 *
 * ⛔ THE RECORDING IS NEVER LOST TO A FAILURE: a failed upload, part or summary
 * keeps the recording (in this tab) and the server's job; Retry continues from
 * where it stopped. Closing with unsaved work asks first.
 *
 * Props:
 *   initialSource   'record' | 'upload' | 'desk'
 *   deskVideo       {id, title} — opens straight onto that Desk session
 *   onAppend(result) → {ok, reason} — offered only when a note is open
 *   onSave({title, result}) → the created note (default: `createVoiceNote`)
 *   onSaved(note)   after a new note was saved
 *   onClose()
 */
const FROM = [
  { value: 'record', label: 'Your microphone' },
  { value: 'upload', label: 'An audio file' },
  { value: 'desk', label: 'A Desk session' },
]

const TOO_BIG_SENTENCE = 'That file is larger than 90 MB. Trim it or export it at a lower quality, then try again.'
const NO_MINUTES_SENTENCE = 'No transcription minutes are left this month. A Desk session still works.'

/** What went wrong, in plain words. That the recording is kept and can be tried again is said by the window itself, so that half of the server's sentence goes. */
const wentWrong = (error, fallback) => (/\(\d{3}\)/.test(error || '') ? fallback : plainReason(error, fallback)).replace(/\s*(Your recording is kept\b.*|Try again\.)$/s, '')

export default function VoiceNoteDialog({
  initialSource = 'record', deskVideo = null, onAppend = null, onSave = null, onSaved = null, onClose,
}) {
  const recorder = useVoiceRecorder({ maxSeconds: MAX_RECORD_SECONDS })
  const [source, setSource] = useState(deskVideo ? 'desk' : initialSource)
  const [file, setFile] = useState(null)
  const [desk, setDesk] = useState({ loading: false, sessions: null, error: '' })
  const [work, setWork] = useState(null)            // {phase, done, total}
  const [error, setError] = useState('')
  const [fileError, setFileError] = useState('')
  const [retry, setRetry] = useState(null)          // () => void
  const [jobId, setJobId] = useState(null)
  const [result, setResult] = useState(null)
  const [title, setTitle] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [confirmingClose, setConfirmingClose] = useState(false)
  const [cap, setCap] = useState(null)
  const fileRef = useRef(null)
  const jobRef = useRef(null)
  jobRef.current = jobId
  const bodyRef = useRef(null)

  const recording = recorder.state === 'recording' || recorder.state === 'paused'
  const busy = Boolean(work) || saving
  const unsaved = Boolean(recorder.blob || file || result || recording)

  useEffect(() => {
    let live = true
    fetchVoiceStatus().then((r) => { if (live && r.ok) setCap(r.data?.cap || null) })
    return () => { live = false }
  }, [])

  // A reload or a closed tab with an unsaved recording asks first; the quiet reload waits (and for an upload too).
  useReloadHold(unsaved || busy, 'a voice note')
  useEffect(() => {
    if (!unsaved) return undefined
    const guard = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [unsaved])

  const fail = (sentence, again) => { setWork(null); setError(wentWrong(sentence, 'That did not work.')); setRetry(() => again) }

  const summarize = useCallback(async (id) => {
    setError(''); setRetry(null)
    setWork({ phase: 'summarizing', done: 0, total: 0 })
    const res = await summarizeVoiceJob(id)
    if (!res.ok) { fail(res.error, () => summarize(id)); return }
    setWork(null)
    setResult(res.data)
    setTitle(defaultVoiceNoteTitle(res.data))
  }, [])

  const transcribe = useCallback(async (blob, filename, src) => {
    setError(''); setRetry(null)
    // A Retry with a live job resumes on the server: nothing is uploaded again, and
    // the label must not say it is (the first walk caught "Uploading…" on a resume).
    setWork(jobRef.current ? { phase: 'transcribing', done: 0, total: 0 } : { phase: 'uploading', done: 0, total: 0 })
    const res = await transcribeRecording({
      blob, filename, source: src, jobId: jobRef.current,
      onProgress: (p) => setWork(p),
    })
    if (res.jobId) setJobId(res.jobId)
    if (!res.ok) { fail(res.error, () => transcribe(blob, filename, src)); return }
    await summarize(res.jobId)
  }, [summarize])

  const summarizeDesk = useCallback(async (video) => {
    setError(''); setRetry(null)
    setWork({ phase: 'summarizing', done: 0, total: 0 })
    const res = await summarizeDeskSession(video.id)
    if (!res.ok) { fail(res.error, () => summarizeDesk(video)); return }
    setWork(null)
    setResult(res.data)
    setTitle(defaultVoiceNoteTitle(res.data))
  }, [])

  // The recorder hands over its blob when it stops (by the member, or at the limit).
  const handedRef = useRef(null)
  useEffect(() => {
    if (recorder.state === 'stopped' && recorder.blob && handedRef.current !== recorder.blob) {
      handedRef.current = recorder.blob
      transcribe(recorder.blob, recorder.filename, 'recording')
    }
  }, [recorder.state, recorder.blob, recorder.filename, transcribe])

  const loadDesk = useCallback(() => {
    setDesk({ loading: true, sessions: null, error: '' })
    return listDeskSessions().then((r) => setDesk(r.ok
      ? { loading: false, sessions: r.data?.sessions || [], error: '' }
      : { loading: false, sessions: [], error: r.error || 'failed' }))
  }, [])
  // The Desk list loads when its source is chosen; a named session opens at once.
  useEffect(() => {
    if (source !== 'desk' || desk.sessions || desk.loading) return
    if (deskVideo) return
    loadDesk()
  }, [source, desk.sessions, desk.loading, deskVideo, loadDesk])
  const deskStarted = useRef(false)
  useEffect(() => {
    if (deskVideo && !deskStarted.current) { deskStarted.current = true; summarizeDesk(deskVideo) }
  }, [deskVideo, summarizeDesk])

  const pickFile = (e) => {
    const picked = e.target.files?.[0] || null
    e.target.value = '' // the same file can be picked again
    if (!picked) return
    const tooBig = picked.size > MAX_UPLOAD_BYTES
    setFileError(tooBig ? TOO_BIG_SENTENCE : '')
    setFile(tooBig ? null : picked)
  }

  const discardAll = () => {
    recorder.reset()
    discardVoiceJob(jobRef.current)
    onClose?.()
  }
  const requestClose = () => {
    if (busy || unsaved) { setConfirmingClose(true); return }
    onClose?.()
  }

  const saveNew = async () => {
    if (saving || !result) return
    setSaving(true); setSaveError('')
    try {
      const created = await (onSave ? onSave({ title, result }) : createVoiceNote({ title, result }))
      discardVoiceJob(jobRef.current)
      recorder.reset()
      onSaved?.(created)
      onClose?.()
    } catch {
      setSaveError("Couldn't save the note. Your recording and its text are still here. Try again.")
    } finally {
      setSaving(false)
    }
  }
  const addHere = () => {
    if (!onAppend || !result) return
    setSaveError('')
    const res = onAppend(result)
    if (res?.ok) {
      discardVoiceJob(jobRef.current)
      recorder.reset()
      onClose?.()
      return
    }
    setSaveError(res?.reason === VOICE_NOTE_LOCKED_SENTENCE
      ? 'This note is locked. Unlock it first, or save this as a new note.'
      : res?.reason || "Couldn't add it to this note.")
  }

  const capMinutes = cap && !cap.unlimited ? Math.floor((cap.capSeconds || 0) / 60) : 0
  const minutesLeft = capMinutes ? Math.floor((cap.remainingSeconds || 0) / 60) : null
  const choosing = !result && !work && !error
  const byVoice = choosing && source !== 'desk'
  const stage = result ? 'result' : error ? 'error' : work ? 'work' : recording ? 'recording' : source

  // The button that was pressed goes with its step (each step's buttons are its own: `key={stage}` below), so the focus moves to the
  // next one: not to the page behind, and never onto a "Stop" where "Start" was.
  useEffect(() => {
    const at = document.activeElement
    if (at && at !== document.body && at.closest('[role="dialog"]')) return
    const dialog = bodyRef.current?.closest('[role="dialog"]')
    ;(dialog?.querySelector('[data-next]') || dialog)?.focus()
  }, [stage])

  const problem = saveError
    || (byVoice && source === 'upload' && fileError)
    || (byVoice && source === 'record' && (recorder.error || (!canRecord() && NO_RECORDER_SENTENCE)))
    || ''
  const noMinutes = byVoice && !recording && minutesLeft === 0

  let foot
  if (result) {
    const asNew = saving ? 'Saving…' : 'Save as a new note'
    foot = (
      <>
        <CancelButton className={`${f.plain} ${styles.discard}`} onClick={requestClose}>Discard</CancelButton>
        {onAppend && <PlainButton onClick={saveNew} disabled={saving}>{asNew}</PlainButton>}
        {onAppend
          ? <MainButton onClick={addHere} disabled={saving}>Add to this note</MainButton>
          : <MainButton onClick={saveNew} disabled={saving}>{asNew}</MainButton>}
      </>
    )
  } else if (error) {
    foot = <><CancelButton onClick={requestClose}>Discard</CancelButton>{retry && <MainButton data-next="" onClick={() => retry()}>Try again</MainButton>}</>
  } else if (work) {
    foot = <CancelButton data-next="" onClick={requestClose} />
  } else if (recording) {
    const paused = recorder.state === 'paused'
    foot = (
      <>
        <PlainButton data-next="" onClick={paused ? recorder.resume : recorder.pause}>{paused ? 'Resume' : 'Pause'}</PlainButton>
        <MainButton onClick={recorder.stop}>Stop and transcribe</MainButton>
      </>
    )
  } else {
    foot = (
      <>
        <CancelButton onClick={requestClose} />
        {source === 'record' && <MainButton data-next="" onClick={() => recorder.start()} disabled={!canRecord()}>Start recording</MainButton>}
        {source === 'upload' && <MainButton onClick={() => transcribe(file, file.name, 'upload')} disabled={!file}>Transcribe</MainButton>}
      </>
    )
  }

  return (
    <>
      <FormWindow title="Voice note" width={520} dismissOnBackdrop={false} onClose={requestClose}
        problem={problem || (noMinutes ? NO_MINUTES_SENTENCE : '')} mild={!problem} foot={<Fragment key={stage}>{foot}</Fragment>}>
        <div className={styles.body} ref={bodyRef}>
          {choosing && !recording && <ChoiceField label="From" value={source} options={FROM} onChange={setSource} />}

          {choosing && source === 'record' && (
            <>
              <div className={styles.clock}>
                <span role="timer" aria-label="Recorded time">{clockLabel(recorder.elapsed)}<small> / {clockLabel(MAX_RECORD_SECONDS)}</small></span>
                <span className={styles.now} data-on={recorder.state === 'recording' ? '' : undefined} aria-live="polite">
                  {recorder.state === 'recording' ? 'Recording' : recorder.state === 'paused' ? 'Paused' : ''}
                </span>
              </div>
              <p className={f.facts}>The recording stays in this window until the note is saved.</p>
            </>
          )}

          {choosing && source === 'upload' && (
            <>
              <div className={styles.file}>
                <PlainButton className={`${f.plain} ${styles.pick}`} data-next="" onClick={() => fileRef.current?.click()}>{file ? 'Choose another file' : 'Choose a file'}</PlainButton>
                {file && <span className={styles.fileName}>{file.name}</span>}
                <input ref={fileRef} type="file" accept={ACCEPTED_AUDIO} className={styles.input} tabIndex={-1} aria-label="Choose an audio file" onChange={pickFile} />
              </div>
              <p className={f.facts}>m4a, mp3, wav or webm, up to 90 MB and 60 minutes.</p>
            </>
          )}

          {byVoice && !recording && minutesLeft > 0 && (
            <p className={f.facts} data-testid="voice-cap">{minutesLeft} of {capMinutes} minutes of transcription left this month.</p>
          )}

          {choosing && source === 'desk' && !deskVideo && (
            <div>
              {desk.loading && <p className={f.facts} role="status">Loading the Desk sessions…</p>}
              {desk.error && <LoadFailed what="the Desk sessions" error={desk.error} onRetry={loadDesk} compact />}
              {desk.sessions?.length === 0 && !desk.error && <p className={f.facts}>No Desk session has a transcript yet.</p>}
              {desk.sessions?.length > 0 && (
                <>
                  <p className={f.facts}>Choose the session to write up.</p>
                  <ul className={f.finds} aria-label="Desk sessions with a transcript">
                    {desk.sessions.map((s) => (
                      <li key={s.id}>
                        <button type="button" onClick={() => summarizeDesk(s)}>
                          <span>{s.title || 'Desk session'}</span>
                          {s.category && <small className={styles.kind}>{s.category}</small>}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}

          {work && (
            <div className={styles.wait} role="status" aria-live="polite" aria-busy="true">
              <p>
                {work.phase === 'uploading' ? 'Uploading the recording…'
                  : work.phase === 'summarizing' ? 'Writing the summary…'
                    : work.total ? `Transcribing part ${Math.min(work.done + 1, work.total)} of ${work.total}…` : 'Transcribing…'}
              </p>
              {work.phase === 'transcribing' && work.total > 0 && (
                <progress className={styles.progress} max={work.total} value={work.done} aria-label={`Transcribed ${work.done} of ${work.total} parts`} />
              )}
            </div>
          )}

          {error && (
            <div className={styles.wait}>
              <p role="alert">{error}</p>
              {retry && source !== 'desk' && !deskVideo && <p className={f.facts}>Your recording is kept. Try again goes on from where it stopped.</p>}
            </div>
          )}

          {result && <Preview result={result} title={title} setTitle={setTitle} />}
        </div>
      </FormWindow>
      {confirmingClose && (
        <ConfirmModal
          title={source === 'desk' ? 'Discard this summary?' : 'Discard this recording?'}
          body={source === 'desk' ? 'It is not saved yet. The Desk session itself stays.' : 'It is not saved anywhere.'}
          confirmLabel="Discard" cancelLabel="Keep it" onConfirm={discardAll} onClose={() => setConfirmingClose(false)}
        />
      )}
    </>
  )
}

/** The note as it will be saved. */
function Preview({ result, title, setTitle }) {
  const id = useId()
  const part = (name, head, children, mark = null) => (
    <section aria-labelledby={`${id}-${name}`}>
      <div className={styles.head}><h3 id={`${id}-${name}`}>{head}</h3>{mark}</div>
      {children}
    </section>
  )
  return (
    <div className={styles.preview} aria-label="Voice note preview" role="region">
      <TextField label="Title" value={title} onChange={setTitle} maxLength={300} />
      <p className={f.facts}>{[sourceLabel(result), dayLabel()].filter(Boolean).join(' · ')}</p>
      {!hasAiSections(result) ? (
        <p className={styles.notice} role="note">
          {result.ai?.sentence || 'There is no summary for this recording.'} The note will hold the transcript.
        </p>
      ) : (
        <>
          {part('summary', 'Summary', <p className={result.summary ? undefined : f.facts}>{result.summary || NO_SUMMARY_SENTENCE}</p>, result.summary && (
            <span className={styles.byAi} title={['Compass', result.ai?.model].filter(Boolean).join(', ')}><UIcon name="sparkle" size={16} data-gold="" />Written by AI</span>
          ))}
          {part('tickers', 'Tickers', result.tickers?.length
            ? <ul className={styles.tickers}>{result.tickers.map((t) => <li key={t}>${t}</li>)}</ul>
            : <p className={f.facts}>No tickers were mentioned.</p>)}
          {part('todo', 'Action items', result.actionItems?.length
            ? <ul className={styles.tasks}>{result.actionItems.map((t) => <li key={t}>{t}</li>)}</ul>
            : <p className={f.facts}>No action items were named.</p>)}
        </>
      )}
      <div className={styles.transcript}>
        <RowFold label={`Transcript, ${result.words || 0} words`}>
          <div>{transcriptParagraphs(result.transcript).map((p, i) => <p key={i}>{p}</p>)}</div>
        </RowFold>
      </div>
      <p className={f.facts}>Nothing is saved yet. The audio is deleted from the server once it is transcribed.</p>
    </div>
  )
}
