import { Suspense, useEffect, useRef, useState } from 'react'
import { mutate } from 'swr'
import {
  buildCaptureIntent, captureConfirmation, captureDestination, submitCapture, TIER_PASSAGE, TIER_REFERENCE,
} from '../../lib/capture'
import { looksLikeUrl, submitThought } from '../../lib/thoughtCapture'
import { createNoteViaApi } from '../../lib/noteCreation'
import { invalidateNoteViews } from '../../lib/offline/invalidateNoteViews'
import { smartChipsEnabled } from '../../lib/smartChipsFlag'
import lazyChunk from '../../lib/lazyChunk'
import plainReason from '../../lib/plainReason'
import { PanelTabs } from '../../board/panelKit'
import { CancelButton, ChoiceField, FormField, FormWindow, MainButton, PlainButton, TextField } from '../formParts'
import f from '../formParts.module.css'
import styles from './CaptureDialog.module.css'

/** S13 (audit 2026-11-05): the quick thought teaches the alert phrasing the Notebook really reads
 *  (lib/alertPhrase.js: an ask, then "if/when", a symbol, a verb such as "closes", a direction and a price -- in a
 *  note, that sentence offers a ready "Set alert" chip). Only where that chip exists (`smartChipsEnabled`); off, the
 *  box keeps its plain prompt rather than teach a sentence nothing reads. */
export const ALERT_EXAMPLE = 'alert me if NVDA closes below 190'
// Tier 2 fix round 1 (review Important 2): the sentence the placeholder teaches is offered HERE (CaptureAlertOffer),
// never only once the saved note is reopened. Loaded only when a thought says "alert" with the chip on.
const CaptureAlertOffer = lazyChunk(() => import('./CaptureAlertOffer'))
export function thoughtPlaceholder() {
  return smartChipsEnabled() ? `Try: ${ALERT_EXAMPLE}` : 'What are you thinking?'
}

// ⛔ MODE IS A SEMANTIC CHOICE, NOT A STYLE. 'thought' writes member-authored content through the Notebook path; 'source'
// writes external material through the web-capture path. They are never silently swapped: turning a member's own words into a
// source quotation (or the reverse) is the one thing the provenance line forbids.
const KINDS = [['thought', 'A thought'], ['source', 'From the web']]
const NEW_NOTE = '__new__'

const STILL_HERE = 'Nothing was saved, and your text is still here.'
/** What stopped it, in plain words (lib/capture.js says which kind it was). */
const wentWrong = (e) => {
  if (e?.kind === 'network') return `Couldn't reach UCT. ${STILL_HERE}`
  if (e?.kind === 'destination') return 'That note is not there any more. Choose another one.'
  return plainReason(e?.kind === 'validation' ? e : null, `Couldn't save that. ${STILL_HERE} Try again.`)
}
const siteOf = (url) => { try { return new URL(url.trim()).hostname.replace(/^www\./, '') } catch { return '' } }
const isWebLink = (url) => /^https?:\/\/[^/\s]/i.test(url.trim())

/** A new note was made for something from the web, and then nothing went into it: it goes to the Trash again. One that has something in
 *  it after all stays (the answer was lost on the way, or somebody wrote in it meanwhile, in another window or on a phone), and so does
 *  one that could not be asked about. */
async function putAwayEmpty(note) {
  try {
    const held = await fetch(`/api/j2/notes/${encodeURIComponent(note.id)}/documents`, { credentials: 'include' })
    if (!held.ok || (await held.json()).documents.length) return
    const { removeIfLeftBlank } = await import('./NotebookPlusLeftBlank')
    if (await removeIfLeftBlank(note, { named: true }) === 'gone') invalidateNoteViews()
  } catch { /* it stays */ }
}

/**
 * "Save to Notebook", from anywhere: THE ONE capture surface (Wave L Slice 2b §1). Palette, hotkey, note, research
 * workspace, the phone's share sheet and every in-app door open THIS component. Context changes DEFAULTS, never semantics.
 *
 * Two kinds. A thought becomes a note of its own (in a ticker's research when it was opened there). Something from the web
 * goes into a note: the one that is open, a recent one, or a new one. The window says where before it is saved, and what was
 * saved after.
 *
 * ⛔ Member-facing language only (§17). The words `capture_type`, `coverage`, `source_kind`, `document_page` and `excerpt`
 * are implementation concepts and never appear on screen.
 *
 * ⛔ This dialog PRESENTS permitted modes; it never decides what is permitted (§18). A full-page attempt is refused by the
 * server, and the permitted alternative is offered as an explicit choice, never a silent downgrade: a member who thinks they
 * saved an article and did not has been lied to.
 */
export default function CaptureDialog({ open, onClose, destination, initial = {}, onSaved, recentDestinations = [] }) {
  // State is INITIALIZED from the opening context, not synced to it by an effect: CaptureHost gives this component a fresh
  // `key` per opening, so a new capture is a new mount and never inherits the last one's half-typed passage.
  // A door that supplies a URL opens on the web; everything else opens on the most frequent action, a quick thought. A share
  // with text but NO url has no citable source, so it opens as a thought (`initial.thought`, Wave L Slice 4).
  const [mode, setMode] = useState(initial.url || initial.passage ? 'source' : 'thought')
  const [thought, setThought] = useState(initial.thought || '')
  const [url, setUrl] = useState(initial.url || '')
  const [title, setTitle] = useState(initial.title || '')
  const [passage, setPassage] = useState(initial.passage || '')
  const [annotation, setAnnotation] = useState('')
  const [into, setInto] = useState(destination?.noteId || NEW_NOTE)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState('')
  const [refused, setRefused] = useState(false)
  const [saved, setSaved] = useState(null)   // { said, result }
  const made = useRef(null)                  // the new note while nothing is in it: a second try does not make another
  const left = useRef(false)
  const putAway = () => { const note = made.current; made.current = null; if (note) putAwayEmpty(note) }
  /** What is still being saved when the window is closed puts its note away itself, if it fails. */
  const leave = () => { left.current = true; if (!saving) putAway(); onClose?.() }

  // The first FIELD takes focus, not the window. ⛔ requestAnimationFrame, not setTimeout(fn, 0): Sheet's own rAF (which
  // focuses the panel) is scheduled first, so this one runs second and wins.
  const firstFieldRef = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const id = requestAnimationFrame(() => firstFieldRef.current?.focus())
    return () => cancelAnimationFrame(id)
  }, [open])

  if (!open) return null

  const ticker = destination?.ticker || null
  const notes = [
    ...(destination?.noteId ? [{ value: destination.noteId, label: destination.contextLabel || 'This note' }] : []),
    { value: NEW_NOTE, label: ticker ? `A new ${ticker} note` : 'A new note' },
    ...recentDestinations.filter((n) => n.id !== destination?.noteId).map((n) => ({ value: n.id, label: n.title?.trim() || 'Untitled' })),
  ]

  /** The note something from the web goes into: the chosen one, or a new one made for it. */
  const noteFor = async () => {
    if (into !== NEW_NOTE) return captureDestination({ noteId: into, noteTitle: notes.find((n) => n.value === into)?.label })
    made.current ??= await createNoteViaApi({ title: title.trim() || siteOf(url) || 'Saved from the web', ticker })
    return captureDestination({ noteId: made.current.id, noteTitle: made.current.title })
  }

  const save = async ({ linkOnly = false } = {}) => {
    const missing = mode === 'thought' ? !thought.trim() && 'Write something first.'
      : (!url.trim() && 'Add the link first.') || (!isWebLink(url) && 'A link starts with https://. Copy it from the browser’s address bar.')
    setProblem(missing || ''); setRefused(false)
    if (missing) { firstFieldRef.current?.focus(); return }
    setSaving(true)
    try {
      let done
      if (mode === 'thought') {
        const result = await submitThought({ text: thought, destination })
        done = { said: ticker ? `Saved as a new note in ${ticker} research.` : 'Saved as a new note.', result }
      } else {
        const note = await noteFor()
        const words = linkOnly ? '' : passage
        // The kind of thing that was SENT is what is confirmed: a link saved into a note that already holds a passage from the
        // same article is a link (captureConfirmation).
        const intent = buildCaptureIntent({ tier: words.trim() ? TIER_PASSAGE : TIER_REFERENCE, url, title, passage: words, annotation, destination: { ...note, ticker } })
        const result = await submitCapture(intent)
        if (made.current?.id === note.noteId) made.current = null
        done = { said: `${captureConfirmation(result, note, intent.tier)}.`, result: { ...result, noteId: note.noteId } }
      }
      setSaved(done)
      onSaved?.(done.result)
      // The Notebook may be open behind this window: its lists, and what the note it went into holds.
      invalidateNoteViews({ tags: true })
      mutate(`/api/j2/notes/${done.result.noteId}/documents`)
    } catch (e) {
      // ⛔ NOTHING is cleared here: retry must never mean retype.
      if (e?.kind === 'rights') setRefused(true)
      else setProblem(wentWrong(e))
    } finally {
      setSaving(false)
      if (left.current) putAway()
    }
  }

  // ⛔ An EXPLICIT transition, never an automatic one (ruling §10): a link pasted into the thought is offered as a source, and
  // the member's own words never become a quotation.
  const asSource = () => { setUrl(thought.trim()); setThought(''); setMode('source') }

  return (
    <FormWindow title="Save to Notebook" width={500} onClose={leave} problem={problem} onEdit={() => setProblem('')}
      foot={saved ? (
        <>
          {saved.result?.noteId && <PlainButton onClick={() => { onSaved?.(saved.result, { open: true }); leave() }}>Open the note</PlainButton>}
          <MainButton onClick={leave}>Done</MainButton>
        </>
      ) : (
        <>
          <CancelButton onClick={leave} />
          <MainButton onClick={() => save()} disabled={saving} data-testid="capture-save">{saving ? 'Saving…' : 'Save'}</MainButton>
        </>
      )}>
      <div>
        {/* Mounted before there is anything to say, so what was saved is announced. */}
        <div role="status" className={f.words}>{saved && <p>{saved.said}</p>}</div>
        {!saved && (
          <div className={styles.form}>
            <div className={styles.kinds}><PanelTabs tabs={KINDS} value={mode} label="What to save" onChange={(m) => { setMode(m); setProblem(''); setRefused(false) }} /></div>
            {mode === 'thought' ? (
              <>
                <textarea ref={firstFieldRef} className={f.area} rows={6} aria-label="Quick thought" aria-invalid={problem && !thought.trim() ? true : undefined}
                  value={thought} onChange={(e) => setThought(e.target.value)} placeholder={thoughtPlaceholder()} />
                {smartChipsEnabled() && /\balert\b/i.test(thought) && (
                  <Suspense fallback={null}><CaptureAlertOffer text={thought} /></Suspense>
                )}
                {looksLikeUrl(thought) && (
                  <div className={styles.offer} role="status">
                    <span>That looks like a link.</span>
                    <button type="button" className={styles.link} onClick={asSource}>Save it from the web</button>
                  </div>
                )}
                <p className={f.facts} data-testid="capture-destination">{ticker ? `It becomes a new note in ${ticker} research.` : 'It becomes a new note.'}</p>
              </>
            ) : (
              <>
                <TextField ref={firstFieldRef} label="Source link" type="url" value={url} onChange={setUrl} wrong={!!problem && !isWebLink(url)} placeholder="https://" autoComplete="off" />
                <TextField label="Source title" value={title} onChange={setTitle} placeholder={siteOf(url) || 'The site’s name, if you leave this empty'} autoComplete="off" />
                <FormField label="Selected passage">
                  <textarea className={f.area} rows={4} aria-label="Selected passage" value={passage} onChange={(e) => setPassage(e.target.value)} placeholder="Paste the sentences you want to keep, in the source’s own words" />
                </FormField>
                <FormField label="Your note">
                  <textarea className={f.area} rows={2} aria-label="Your note" value={annotation} onChange={(e) => setAnnotation(e.target.value)} placeholder="What you make of it" />
                </FormField>
                <div data-testid="capture-destination-picker"><ChoiceField label="Save into" value={into} options={notes} onChange={setInto} /></div>
                {refused && (
                  <div className={styles.offer} role="alert">
                    <span>This page can&apos;t be saved in full. Keep the passage you need, or save the link alone.</span>
                    <button type="button" className={styles.link} onClick={() => save({ linkOnly: true })}>Save the link only</button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </FormWindow>
  )
}
