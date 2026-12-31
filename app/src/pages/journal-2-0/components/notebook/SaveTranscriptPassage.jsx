import { useEffect, useMemo, useRef, useState } from 'react'
import { mutate as mutateSWR } from 'swr'
import {
  fetchQuarters, fetchTranscript, savePassage,
  turnWords, quarterText,
} from '../../lib/researchCapture'
import { createNoteViaApi } from '../../lib/noteCreation'
import { settleNoteWrite } from '../../lib/offline/settleNoteWrite'
import plainReason from '../../lib/plainReason'
import LoadFailed from '../LoadFailed'
import { ChoiceField, FormField, FormRow, FormWindow, MainButton, PlainButton, TextField } from '../formParts'
import f from '../formParts.module.css'
import PoliteStatus from './PoliteStatus'
import useToolbarRoving from '../../lib/useToolbarRoving'
import { isoDayText } from './captureStamp'
import styles from './SaveTranscriptPassage.module.css'

const NEW_NOTE = '__new__'
const EMPTY = Object.freeze([])

/** "That is not a ticker symbol." is worth reading; a fault of the server is not, and can be tried again. */
const refusal = (error) => (error?.status >= 400 && error.status < 500 ? plainReason(error, '') : '')

/** The member's selection, when it sits inside `el` -- what they meant to quote. */
function selectionInside(el) {
  if (typeof window === 'undefined' || !el || !window.getSelection) return ''
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount) return ''
  const node = sel.getRangeAt(0).commonAncestorContainer
  return el.contains(node) ? sel.toString().trim() : ''
}

/**
 * Wave 13 lane 13G-1 -- save a call-transcript passage into a note as a cited excerpt.
 *
 * The member picks a quarter UCT already HOLDS (the server reads only its cache and its stored
 * transcript index -- nothing is fetched, never AlphaVantage), a speaker turn, and the words;
 * the server re-checks the words are on that turn and files them as an ordinary excerpt, cited
 * `{call, date, source} · p.{turn}`. Nothing is saved until Save is pressed.
 *
 * The window shows one thing at a time: the call, or the passage taken from it. Saving goes back to the call,
 * where the next passage is.
 *
 * Two doors, one sheet (the doors are `TranscriptDoors.jsx`, which load this file on use):
 *   - the ticker research workspace (`SaveTranscriptButton`): the member picks the note;
 *   - the note editor's /transcript insert (`TranscriptInsertHost`): the note is the open one,
 *     and the excerpt node lands at the caret.
 */
export default function SaveTranscriptPassage({
  open, onClose, symbol: givenSymbol = '', notes = null, fixedNoteId = null,
  quarter: preferredQuarter = null, onSaved, onOpenNote,
}) {
  const [symbol, setSymbol] = useState(givenSymbol || '')
  const [symbolDraft, setSymbolDraft] = useState(givenSymbol || '')
  const [quarters, setQuarters] = useState(null)
  const [quarter, setQuarter] = useState('')
  const [transcript, setTranscript] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [asked, setAsked] = useState(0)
  const [loading, setLoading] = useState(false)
  const [find, setFind] = useState('')
  const [turn, setTurn] = useState(null)
  const [passage, setPassage] = useState('')
  const [annotation, setAnnotation] = useState('')
  const [dest, setDest] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [fetchedNotes, setFetchedNotes] = useState(null)
  const [notesLost, setNotesLost] = useState(null)      // why the member's notes on the ticker could not be read
  const [notesAsked, setNotesAsked] = useState(0)
  // The new note that was made for a call while its passage could not be saved: { of, id, title }. The next try goes into it.
  const made = useRef(null)
  const turnRefs = useRef({})
  // The passage as it was cut down, while the member looks at the call again: { of, marked, words }.
  const cut = useRef(null)
  const passageRef = useRef(null)
  const wrapRef = useRef(null)
  // Lane KEYS3 (Q19): the turns are ONE Tab stop (a call has fifty or more, each with a Quote
  // button, all of them before the passage editor). Down and Up move turn to turn.
  const turnsRoving = useToolbarRoving({ orientation: 'vertical' })

  useEffect(() => {
    if (!open) return
    setSymbol(givenSymbol || '')
    setSymbolDraft(givenSymbol || '')
    setResult(null)
    setError('')
    cut.current = null
    made.current = null
  }, [open, givenSymbol])

  // A door that was not handed the member's notes (the calendar's transcript panel) asks for
  // their notes on this ticker; the workspace hands its own list in.
  // ⛔ One that could not be read is said: it stood here as "no notes", and the passage went into a second note beside the one it was for.
  useEffect(() => {
    if (!open || fixedNoteId || notes !== null || !symbol) return undefined
    let live = true
    setNotesLost(null)
    fetch(`/api/j2/notes?ticker=${encodeURIComponent(symbol)}&limit=50`, { credentials: 'include' })
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() })
      .then((d) => { if (live) setFetchedNotes(Array.isArray(d?.notes) ? d.notes : []) })
      .catch((e) => { if (live) { setFetchedNotes([]); setNotesLost(e) } })
    return () => { live = false }
  }, [open, fixedNoteId, notes, symbol, notesAsked])
  const destNotes = useMemo(() => notes ?? fetchedNotes ?? EMPTY, [notes, fetchedNotes])

  useEffect(() => {
    if (fixedNoteId) return
    setDest((d) => (d && d !== NEW_NOTE ? d : (destNotes.length ? destNotes[0].id : NEW_NOTE)))
  }, [destNotes, fixedNoteId])

  // The quarters UCT holds for this symbol.
  useEffect(() => {
    if (!open || !symbol) return undefined
    let live = true
    setQuarters(null)
    setTranscript(null)
    setTurn(null)
    setLoadError(null)
    fetchQuarters(symbol)
      .then((d) => {
        if (!live) return
        const qs = Array.isArray(d?.quarters) ? d.quarters : []
        setQuarters(qs)
        const preferred = qs.find((x) => x.quarter === preferredQuarter)
        setQuarter(preferred ? preferred.quarter : (qs.length ? qs[0].quarter : ''))
      })
      .catch((e) => { if (live) { setQuarters([]); setLoadError(e) } })
    return () => { live = false }
  }, [open, symbol, preferredQuarter, asked])

  // The chosen call, as numbered speaker turns.
  useEffect(() => {
    if (!open || !symbol || !quarter) return undefined
    let live = true
    setLoading(true)
    setTranscript(null)
    setTurn(null)
    setLoadError(null)
    fetchTranscript(symbol, quarter)
      .then((d) => { if (live) setTranscript(d) })
      .catch((e) => { if (live) setLoadError(e) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [open, symbol, quarter, asked])

  const turns = useMemo(() => {
    const all = transcript?.turns || []
    const q = find.trim().toLowerCase()
    return q ? all.filter((t) => t.text.toLowerCase().includes(q)) : all
  }, [transcript, find])

  // Lane KEYS3 (Q19): when the call has loaded, focus lands on the first turn's Quote button,
  // past Close, the call select and the find box. Not the find box itself: on a phone that
  // raises the keyboard over the call (it is one Shift+Tab back). Only while focus is still on
  // the sheet itself or outside it: a member already inside the sheet keeps their place.
  useEffect(() => {
    if (!open || !transcript) return
    const list = turnsRoving.ref.current
    const first = list?.querySelector('button[tabindex="0"]') || list?.querySelector('button')
    if (!first) return
    const dlg = wrapRef.current?.closest('[role="dialog"]')
    const at = document.activeElement
    const moved = Boolean(dlg && at && at !== dlg && dlg.contains(at))
    if (!moved) first.focus({ preventScroll: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per call that loads
  }, [open, transcript])

  const pickTurn = (t) => {
    const of = `${symbol} ${quarter} ${t.turn}`
    const marked = selectionInside(turnRefs.current[t.turn])
    const was = cut.current
    // The same turn again: the words as they were left, unless others are marked now (a browser may still hold the old mark).
    const again = was?.of === of && (!marked || marked === was.marked) ? was.words : ''
    cut.current = { of, marked, words: '' }
    setTurn(t)
    setPassage(again || marked || turnWords(t))
    setError('')
    setResult(null)
    requestAnimationFrame(() => passageRef.current?.focus())
  }

  // Back to the call, at the turn that was open.
  const backToCall = () => {
    const at = turn?.turn
    setTurn(null)
    setError('')
    requestAnimationFrame(() => turnRefs.current[at]?.closest('li')?.querySelector('button')?.focus())
  }

  const save = async () => {
    if (!turn || !passage.trim() || saving) return
    setSaving(true)
    setError('')
    const isNew = !fixedNoteId && dest === NEW_NOTE
    const title = `${symbol} ${quarterText(quarter)} call`
    if (made.current?.of !== title) made.current = null
    try {
      let noteId = fixedNoteId || dest
      let noteTitle = null
      if (isNew) {
        if (!made.current) {
          const created = await createNoteViaApi({ title, ticker: symbol })
          made.current = { of: title, id: created.id, title: created.title }
        }
        noteId = made.current.id
        noteTitle = made.current.title
      } else if (!fixedNoteId) {
        noteTitle = destNotes.find((n) => n.id === dest)?.title || null
      }
      const out = await savePassage({
        noteId, symbol, quarter, turn: turn.turn, passage, annotation: annotation.trim(),
      })
      // ⛔ The save ADVANCED the note (the server placed the node). Land that revision, or the
      // offline queue reads the member's own write as somebody else's and forks the note.
      await settleNoteWrite(noteId, out)
      mutateSWR(`/api/j2/notes/${noteId}/excerpts`)
      setResult({ ...out, noteId, noteTitle })
      setAnnotation('')
      backToCall()
      cut.current = null
      if (isNew) made.current = null
      onSaved?.(out, noteId)
    } catch (e) {
      // What has happened by now: nothing to a note the member had, no new note either, or a new note without its passage.
      const why = refusal(e)
      setError(!isNew ? why || "Couldn't save that passage. Your note is unchanged."
        : !made.current ? plainReason(e.detail, "Couldn't make the new note, so nothing was saved. Try again.")
          : `${why || "Couldn't save that passage."} The new note is made, and the next try saves into it.`)
    } finally {
      setSaving(false)
    }
  }

  if (!open) return null
  const heldNothing = quarters && quarters.length === 0 && !loadError
  const refused = refusal(loadError)
  const passageName = turn && `Passage from turn ${turn.turn}${turn.speaker ? ` (${turn.speaker})` : ''}`
  const calls = (quarters || []).map((q) => ({ value: q.quarter, label: [quarterText(q.quarter), isoDayText(q.callDate)].filter(Boolean).join(', ') }))
  const said = result && `${result.deduped ? 'Already saved' : 'Saved'} to ${fixedNoteId ? 'this note' : `“${result.noteTitle?.trim() || 'Untitled'}”`}, cited to turn ${result.turn}.`

  return (
    <FormWindow title="Save from a call transcript" note={givenSymbol ? symbol : null} width={660} onClose={onClose}
      problem={error}
      aside={turn
        ? <PlainButton onClick={() => { cut.current = { ...cut.current, words: passage.trim() ? passage : '' }; backToCall() }}>Back to the call</PlainButton>
        : result && (
          <span className={styles.done} role="status" data-saved-excerpt={result.excerpt?.id || ''}>
            <span>{said}</span>
            {onOpenNote && !fixedNoteId && <PlainButton onClick={() => onOpenNote({ id: result.noteId })}>Open the note</PlainButton>}
          </span>
        )}
      foot={turn
        ? <MainButton onClick={save} disabled={saving || !passage.trim()}>{saving ? 'Saving…' : 'Save passage'}</MainButton>
        : <PlainButton onClick={onClose}>{result ? 'Done' : 'Cancel'}</PlainButton>}>
      <div className={styles.wrap} data-save-transcript="" ref={wrapRef}>
        <div className={styles.call} hidden={!!turn}>
          <div className={styles.pick}>
            {!givenSymbol && (
              <form className={styles.ticker} onSubmit={(e) => {
                e.preventDefault()
                setSymbol(symbolDraft.trim().toUpperCase().replace(/^\$/, ''))
              }}>
                <TextField label="Ticker" value={symbolDraft} onChange={setSymbolDraft} placeholder="NVDA" autoComplete="off" />
                <PlainButton type="submit" className={`${f.plain} ${styles.find}`}>Find calls</PlainButton>
              </form>
            )}
            {calls.length > 0 && (
              <FormRow long>
                <div data-tour="transcript-call"><ChoiceField label="Call" value={quarter} options={calls} onChange={setQuarter} /></div>
                <div data-tour="transcript-find"><TextField label="Find in this call" type="search" value={find} onChange={setFind} placeholder="margin, guidance, supply" /></div>
              </FormRow>
            )}
          </div>

          {symbol && quarters === null && <p className={f.facts} role="status">Looking for the calls…</p>}
          {heldNothing && (
            <p className={f.words} role="note" data-no-transcript="">
              No {symbol} call is stored yet. Open the call once in the UCT Terminal&apos;s transcript panel, then save from it here.
            </p>
          )}
          {refused
            ? <p className={styles.refused} role="alert">{refused}</p>
            : <LoadFailed what={quarters?.length ? 'this call' : `the ${symbol} calls`} error={loadError} onRetry={() => setAsked((n) => n + 1)} />}
          {loading && <p className={f.facts} role="status">Loading the call…</p>}

          {transcript && (
            <>
              {/* FIN-A11Y (review R4, M-16): the find box narrows the turns silently; say how many are left. */}
              <PoliteStatus data-transcript-count=""
                text={find.trim() ? `${turns.length} ${turns.length === 1 ? 'turn mentions' : 'turns mention'} “${find.trim()}”.` : ''} />
              <ol className={styles.turns} aria-label="Speaker turns" data-tour="transcript-turns"
                ref={turnsRoving.ref} onKeyDown={turnsRoving.onKeyDown} onFocus={turnsRoving.onFocus}>
                {turns.map((t) => (
                  <li key={t.turn}>
                    <div className={styles.turnHead}>
                      <span className={styles.speaker}>{t.speaker || 'Speaker'}</span>
                      <span className={styles.turnNo}>Turn {t.turn}</span>
                      <PlainButton className={`${f.plain} ${styles.quote}`}
                        onMouseDown={(e) => e.preventDefault() /* keep the member's selection */}
                        onClick={() => pickTurn(t)} aria-label={`Quote from turn ${t.turn}`} data-tour="transcript-quote">
                        Quote
                      </PlainButton>
                    </div>
                    <p ref={(el) => { turnRefs.current[t.turn] = el }}>{turnWords(t)}</p>
                  </li>
                ))}
                {turns.length === 0 && <li className={f.facts}>No turn mentions “{find.trim()}”.</li>}
              </ol>
              {transcript.source && <p className={styles.source}>Source: {transcript.source}</p>}
            </>
          )}
        </div>

        {turn && (
          <div className={styles.passage} data-passage-editor="">
            <FormField label={passageName} hint="Trim it to the words you keep.">
              <textarea ref={passageRef} className={f.area} rows={6} aria-label={passageName} value={passage} onChange={(e) => setPassage(e.target.value)} />
            </FormField>
            <TextField label="Why it matters" value={annotation} onChange={setAnnotation} placeholder="In your own words, if you like" />
            {!fixedNoteId && (
              <ChoiceField label="Save into" value={dest} onChange={setDest}
                options={[...destNotes.map((n) => ({ value: n.id, label: n.title?.trim() || 'Untitled' })), { value: NEW_NOTE, label: `A new ${symbol} note` }]} />
            )}
            <LoadFailed compact what={`your ${symbol} notes`} error={notesLost} onRetry={() => setNotesAsked((n) => n + 1)} />
          </div>
        )}
      </div>
    </FormWindow>
  )
}
