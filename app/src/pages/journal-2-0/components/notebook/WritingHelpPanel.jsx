import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import { INSIDE_ANSWER_SENTENCE, draftParagraphs } from '../../lib/writingHelp'
import {
  WRITING_HELP_CHOICES, WRITING_HELP_LANGUAGES, streamWritingHelp,
} from '../../lib/writingHelpStream'
import { useReloadHold } from '../../../../lib/useReloadHold'
import styles from './WritingHelpPanel.module.css'

const CHOICES = WRITING_HELP_CHOICES.map((c) => ({ value: c.id, label: c.label }))
const LANGUAGES = WRITING_HELP_LANGUAGES.map(([value, label]) => ({ value, label }))

/** How much of the note is selected right now, in characters (0: nothing, so the whole note). */
function selectedLength(editor) {
  if (!editor || editor.isDestroyed) return 0
  const { selection: s, doc } = editor.state
  return s.empty || s.node ? 0 : doc.textBetween(s.from, s.to, '\n\n', ' ').trim().length
}

/**
 * Wave 7 lane H (H2) — writing help: one part of the note's AI window (NoteAiPanel.jsx).
 *
 * ⛔⛔ THE DRAFT LIVES HERE, NEVER IN THE NOTE (ruling D-H1). It streams into
 * this part's state; Accept is the one moment anything reaches the document
 * (`onAccept`, which inserts ONE labelled `askInsert` block); Discard drops the
 * draft and removes nothing from the note, because nothing was ever added.
 *
 * ⛔ Every refusal is a sentence rendered here — the daily limit
 * ("You've used today's writing help — it resets at midnight ET"), a paid-plan
 * refusal, a failure mid-stream. A click that seems to do nothing is the
 * defect this file must never have.
 *
 * Props:
 *   slot — the element of the open window to draw into, or null while another part shows
 *   editor — the note's editor: what is selected in it is what the draft is written from
 *   capture() — `{ scope, text, range, originalText, insideAnswer }` (lib/writingHelp.js), read when it is asked to write
 *   onAccept(draft) — inserts; returns `{ ok, replaced }` / `{ ok: false, reason }`
 *   onDone() — after an accepted draft
 */
export default function WritingHelp({ slot, editor, noteId, capture, onAccept, onDone }) {
  const [choiceId, setChoiceId] = useState(CHOICES[0].value)
  const [lang, setLang] = useState(LANGUAGES[0].value)
  const [status, setStatus] = useState('idle')   // idle | writing | ready | error
  useReloadHold(status === 'writing' || status === 'ready', 'a draft in the notebook')      // stored nowhere until it is accepted
  const [draft, setDraft] = useState('')
  const [meta, setMeta] = useState(null)
  const [error, setError] = useState('')
  const [picked, setPicked] = useState(() => selectedLength(editor))
  // What the draft is written from: the passage's words and its place in the note, and for the line above how many
  // characters that was (0: the whole note; null: nothing asked for).
  const askedRef = useRef(null)
  const [asked, setAsked] = useState(null)
  const abortRef = useRef(null)
  useEffect(() => () => abortRef.current?.abort(), [])
  // The window is not modal: the member may select other words while it is open, and the line follows.
  useEffect(() => {
    if (!slot || !editor || editor.isDestroyed) return undefined
    const read = () => setPicked(selectedLength(editor))
    read()
    editor.on('selectionUpdate', read)
    return () => { editor.off('selectionUpdate', read) }
  }, [slot, editor])
  // The note stays open to typing while a draft is written and while it waits, so the passage moves: its place moves along.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return undefined
    const follow = ({ transaction, appendedTransactions = [] }) => {
      const held = askedRef.current
      if (held?.scope !== 'selection') return
      let { from, to } = held.range
      for (const { mapping } of [transaction, ...appendedTransactions]) {
        from = mapping.map(from, 1)
        to = Math.max(from, mapping.map(to, -1))
      }
      askedRef.current = { ...held, range: { from, to } }
    }
    editor.on('transaction', follow)
    return () => { editor.off('transaction', follow) }
  }, [editor])

  /** "Try again": the same passage (or the whole note), in the words it holds by now. */
  const askedAgain = () => {
    const held = askedRef.current
    if (!held || !editor || editor.isDestroyed) return held
    const { doc } = editor.state
    const passage = held.scope === 'selection'
    const text = doc.textBetween(passage ? held.range.from : 0, passage ? held.range.to : doc.content.size, '\n\n', ' ')
    return text.trim() ? { ...held, text, originalText: passage ? text : null } : held
  }

  const choice = WRITING_HELP_CHOICES.find((c) => c.id === choiceId) || WRITING_HELP_CHOICES[0]

  const fail = (sentence) => { askedRef.current = null; setAsked(null); setStatus('error'); setError(sentence) }
  const write = async (again) => {
    const req = (again === true && askedAgain()) || capture()
    if (!req) return
    // ⛔ D-H7: inside an Ask answer nothing could be placed, so nothing is asked for and none of the day's use is spent.
    if (req.insideAnswer) { fail(INSIDE_ANSWER_SENTENCE); setDraft(''); return }
    askedRef.current = req
    setAsked(req.scope === 'selection' ? req.text.trim().length : 0)
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    setStatus('writing'); setDraft(''); setError(''); setMeta(null)
    const res = await streamWritingHelp({
      noteId, choice, lang, scope: req.scope, text: req.text, signal: ac.signal,
      onStart: setMeta, onDelta: setDraft,
    })
    if (ac.signal.aborted || res.aborted) return
    if (res.notNow) { clear(); return }
    if (!res.ok) { fail(res.error); return }
    setDraft(res.text)
    setMeta({ model: res.model, action: res.action, instruction: res.instruction })
    setStatus('ready')
  }
  const clear = () => {
    abortRef.current?.abort()
    askedRef.current = null
    setAsked(null); setStatus('idle'); setDraft(''); setError(''); setMeta(null)
  }
  const accept = () => {
    const req = askedRef.current
    const res = onAccept({
      draft, action: meta?.action || choice.action, model: meta?.model || null,
      instruction: meta?.instruction || choice.label, scope: req.scope,
      range: req.range, originalText: req.originalText,
    })
    if (res?.ok) { clear(); onDone(); return }
    setError(INSIDE_ANSWER_SENTENCE)   // the draft stays, to be accepted once the cursor stands elsewhere
  }

  if (!slot) return null
  const writing = status === 'writing'
  const ready = status === 'ready'
  const from = asked ?? picked
  return createPortal(
    <div className={styles.wrap}>
      <p className={styles.scope} data-testid="writing-scope">
        {`${ready ? 'Written from' : 'Works on'} ${from > 0 ? `what you selected (${from.toLocaleString('en-US')} characters)` : 'the whole note'}.`}
        {asked == null && from === 0 && ' Select some words to work on just those.'}
      </p>
      <div className={styles.ask}>
        <ChoiceMenu ariaLabel="What to do" value={choiceId} options={CHOICES} onChange={setChoiceId} disabled={writing} />
        {choice.action === 'translate' && (
          <ChoiceMenu ariaLabel="Language to translate into" value={lang} options={LANGUAGES} onChange={setLang} disabled={writing} />
        )}
        {!ready && (writing
          ? <button type="button" className={styles.secondary} onClick={clear}>Stop</button>
          : <button type="button" className={styles.primary} onClick={write} data-ai-first="">Write it</button>)}
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.preview} role="region" aria-label="Draft preview" aria-live="polite" aria-busy={writing}
        hidden={!draft && !writing}>
        {draft ? draftParagraphs(draft).map((p, i) => <p key={i}>{p}</p>) : <p className={styles.wait}>Writing…</p>}
      </div>
      {ready && (
        <div className={styles.actions}>
          <button type="button" className={styles.primary} onClick={accept}>Accept</button>
          <button type="button" className={styles.secondary} onClick={() => write(true)}>Try again</button>
          <button type="button" className={styles.secondary} onClick={clear}>Discard</button>
          {/* ⛔ Audit 2026-11-05, S5 (B16): never the raw model id. The inserted block still records its model. */}
          <span className={styles.fine}>Drafted by AI. Your note changes only when you accept.</span>
        </div>
      )}
    </div>,
    slot,
  )
}
