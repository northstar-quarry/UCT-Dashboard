// P3b Task 5: the picker "Add an example note" opens (plan R-P3b-9): the author's live notes of the style item's
// kind (its listed payload's `kindId`, the kind the server checks a note against), newest first, with a search
// box; each row is a button named by the note's title and date. Picking one hands `{id, title}` up; the door
// (AddExampleNoteDoor.jsx) then opens the preview sheet.
// ⛔ Lazy-only: AddExampleNoteDoor.jsx imports this, and that door is itself loaded on demand (lazyChunk) by the
//    lazy styles chunk and the lazy gallery; nothing in the Notebook's first open does (P3b-R9, +0 B).
import { useEffect, useId, useState } from 'react'
import UIcon from '../../../../../components/ui/UIcon'
import { dateWord } from '../../../../../lib/journal-2-0/format'
import { getStyleItemKind, useExampleCandidates } from '../../../lib/styleLibrary'
import Window from '../library/Window'
import p from '../library/parts.module.css'
import { libraryError } from './styleErrors'

export const PICKER_TITLE = 'Pick a note for your example'
const NO_KIND_SENTENCE = "This template has no note type, so it can't have an example."
const KIND_FAILED = "Couldn't read this template's note type. Try again."
const NOTES_FAILED = "Couldn't load your notes. Try again."

/** The day a note was made, in words; the year only when it is not this one. */
export function noteDate(iso) {
  return Number.isFinite(Date.parse(iso || '')) ? dateWord(iso) : ''
}

/**
 * The picker: the member's notes of the style item's kind.
 * @param styleItemId the author's style item
 * @param onPick      `(note) => void` with `{id, title}`
 * @param onClose     Escape, or the window's own close
 */
export default function ExampleNotePicker({ styleItemId, onPick, onClose }) {
  const uid = useId()
  const [kind, setKind] = useState({ phase: 'loading' })      // loading | ready | none | error
  const [asked, setAsked] = useState(0)                       // "Try again" bumps this
  const [query, setQuery] = useState('')

  useEffect(() => {
    let live = true
    setKind({ phase: 'loading' })
    getStyleItemKind(styleItemId).then(
      (id) => { if (live) setKind(id ? { phase: 'ready', id } : { phase: 'none' }) },
      (err) => { if (live) setKind({ phase: 'error', message: libraryError(err, KIND_FAILED) }) },
    )
    return () => { live = false }
  }, [styleItemId, asked])

  const { notes, error, isLoading } = useExampleCandidates(kind.phase === 'ready' ? kind.id : null)
  const q = query.trim().toLowerCase()
  const shown = q ? notes.filter((n) => String(n.title || '').toLowerCase().includes(q)) : notes
  const loading = kind.phase === 'loading' || (kind.phase === 'ready' && isLoading && !notes.length)

  return (
    <Window open steady onClose={onClose} title={PICKER_TITLE} maxWidth={560}>
      <div className={p.searchBar}>
        <div className={p.search}>
          <UIcon name="search" size={16} gold={false} className={p.searchIcon} />
          <input type="search" className={`${p.input} ${p.searchInput}`} value={query} onChange={(e) => setQuery(e.target.value)}
            aria-label="Search your notes" aria-describedby={`${uid}-what`} placeholder="Search your notes" />
        </div>
      </div>
      <p className={`${p.note} ${p.inset}`} id={`${uid}-what`}>Notes of this template’s type, newest first.</p>
      {kind.phase === 'none' && <p className={`${p.error} ${p.inset}`} role="alert">{NO_KIND_SENTENCE}</p>}
      {kind.phase === 'error' && (
        <div className={`${p.actions} ${p.inset}`}>
          <p className={p.error} role="alert">{kind.message}</p>
          <button type="button" className={p.btn} onClick={() => setAsked((n) => n + 1)}>Try again</button>
        </div>
      )}
      {error && <p className={`${p.error} ${p.inset}`} role="alert">{libraryError(error, NOTES_FAILED)}</p>}
      {loading && <p className={`${p.note} ${p.inset}`} role="status">Loading your notes…</p>}
      {kind.phase === 'ready' && !loading && !error && !shown.length && (
        <p className={`${p.note} ${p.inset}`} role="status">
          {q ? 'None of your notes of this type match.' : "You don't have a note of this type yet."}
        </p>
      )}
      {shown.length > 0 && (
        <ul className={p.list} aria-label="Your notes">
          {shown.map((n) => {
            const title = n.title || 'Untitled note'
            const date = noteDate(n.createdAt)
            return (
              <li key={n.id} className={p.item}>
                <button type="button" className={p.itemMain} data-example-note={n.id}
                  aria-label={date ? `${title}, ${date}` : title}
                  onClick={() => onPick?.({ id: n.id, title: n.title || '' })}>
                  <span className={p.itemText}><span className={p.itemName}>{title}</span></span>
                  {date && <span className={`${p.rowEnd} ${p.itemFacts}`}>{date}</span>}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Window>
  )
}
