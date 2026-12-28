// Notebook widgets phase 2, wave 11 (Task 11.16): UCT's official templates (ruling W11-R4) in the New note window.
//
// TemplatePicker.jsx draws these while the member searches (the Template library's own window is where they are browsed),
// or always when that window cannot open, in the server's group order (`LIBRARY_GROUPS`).
//   * A search matches a template's title, description and what it contains.
//   * It tells the picker how many templates it is showing (`onMatches`), so the picker's "No templates match" line
//     and its screen-reader line never contradict a match on the same screen (fix round 1 I-2).
//   * Each is one of the window's rows (PickerRow): a press makes the note AT ONCE (libraryUse.js: titled
//     "{Template} · {Ddd, Mon D}", no second sheet; audit 2026-11-05, spec S9). "Preview" beside it opens
//     TemplateDetailSheet: the outline, then the member's own data, then Use, Customize first and, for a template with a
//     routine or tracker, "Also start this every weekday". ⛔ The list itself never asks for a preview with the member's
//     data: one `GET /library`, nothing else.
//   * The new note lands through the host (`landNote`), which closes the New note sheet and tells every note view
//     (invalidateNoteViews); without a host the section tells them itself and opens the note.
// ⛔ LAZY. Reached only through TemplatePicker.jsx's dynamic import while `widgetsWaveOn(11)`.
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { LIBRARY_GROUPS, libraryList } from '../../../lib/templateLibrary'
import { MAKING_SENTENCE, useLibraryTemplate } from './libraryUse'
import PickerRow, { RowSide } from '../TemplatePickerRow'
import TemplateDetailSheet from './TemplateDetailSheet'
import p from './parts.module.css'

export const SECTION_TITLE = 'Template library'
export const IN_YOURS = 'In your templates'
export const PREVIEW_LABEL = 'Preview'
export const LOADING_SENTENCE = 'Loading the Template library…'

const text = (v) => (typeof v === 'string' ? v : '')
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** The listed rows of a `GET /library` answer (`{templates: [...]}`, the gallery's list envelope). */
export function libraryRows(data) {
  const rows = isRecord(data) ? (Array.isArray(data.templates) ? data.templates : data.items) : null
  return (Array.isArray(rows) ? rows : []).filter((r) => isRecord(r) && (typeof r.id === 'string' || typeof r.id === 'number'))
}

/** Does a library row match the picker's search (already trimmed and lower-cased)? Title, description, contains. */
export function libraryMatches(row, q) {
  if (!q) return true
  const names = Array.isArray(row.contains) ? row.contains.filter((n) => typeof n === 'string') : []
  return [text(row.title), text(row.description), ...names].join(' ').toLowerCase().includes(q)
}

/**
 * @param query    the picker's search, trimmed and lower-cased
 * @param busy     the picker is making a note
 * @param navigate the app router's navigate, for the adoption sheet a detail opens
 * @param onMatches `(n, settled) => void`: how many templates the section shows right now (0 when it shows none);
 *                 `settled` is false until the list has answered
 * @param landNote `(note) => void`: the picker's host lands a note made by a Use (closing its sheet; 11.20 walk D1)
 */
export default function TemplateLibrarySection({ query = '', busy = false, navigate = null, onMatches, landNote = null }) {
  const uid = useId()
  const [answer, setAnswer] = useState(null)      // null while asking, then {ok, data | code, message}
  const [open, setOpen] = useState(null)          // the row whose detail is open
  // The Preview button that opened it: focus returns there on close, a tap included (WebKit never focuses a tapped
  // button, so the Sheet's own record of "where focus was" is the New note panel, not this button).
  const openerRef = useRef(null)
  const preview = (item, button) => { openerRef.current = button || null; setOpen(item) }
  const [using, setUsing] = useState(false)
  const [said, setSaid] = useState('')
  const usingRef = useRef(false)
  const use = async (item) => {
    if (usingRef.current || busy) return
    usingRef.current = true
    setUsing(true)
    setSaid('')
    try {
      setSaid(await useLibraryTemplate(item, { landNote, navigate }))
    } finally {
      usingRef.current = false
      setUsing(false)
    }
  }

  useEffect(() => {
    let alive = true
    libraryList().then((out) => { if (alive) setAnswer(out) })
    return () => { alive = false }
  }, [])

  const rows = useMemo(() => libraryRows(answer?.ok ? answer.data : null), [answer])
  // The server's group order, then the list's own within a group; a row of a group this bundle does not know is left out.
  const shown = useMemo(
    () => LIBRARY_GROUPS.flatMap((g) => rows.filter((r) => r.group === g.key && libraryMatches(r, query))),
    [rows, query],
  )

  // The second argument says the count is an answer: false while the list is still being asked for (0 then means
  // "not yet", not "none"), so the picker's touch count waits for it instead of speaking a number that will change.
  const settled = answer !== null
  useEffect(() => { onMatches?.(shown.length, settled) }, [shown.length, settled, onMatches])
  useEffect(() => () => { onMatches?.(0) }, [onMatches])

  // Dark (wave 11 or the library switch off at the server): the route is the gallery's 404, and the picker shows
  // nothing for it, as it shows no gallery door while the gallery is off.
  if (answer && !answer.ok && answer.code === 'unavailable') return null
  if (answer?.ok && !shown.length) return null

  return (
    <section className={p.group} aria-labelledby={`${uid}-title`} data-template-library="">
      <div className={p.groupHead}><h3 className={p.label} id={`${uid}-title`}>{SECTION_TITLE}</h3></div>
      {answer === null && <p className={`${p.note} ${p.inset}`} role="status">{LOADING_SENTENCE}</p>}
      {/* Mounted empty with the section and filled after, so a change is announced (a region that arrives holding
          its words is often not read). */}
      <p className={using || said ? `${p.note} ${p.inset}` : 'sr-only'} aria-live="polite" data-library-use-status="">{using ? MAKING_SENTENCE : said}</p>
      {answer && !answer.ok && <p className={`${p.note} ${p.inset}`} role="status" data-refusal={answer.code}>{answer.message}</p>}
      {shown.length > 0 && (
        <div role="group" aria-labelledby={`${uid}-title`}>
          {shown.map((item) => (
            <PickerRow key={item.id} name={text(item.title)} label={`${text(item.title)}, from the Template library`} disabled={busy || using}
              hint={[item.inYourTemplates === true && IN_YOURS, text(item.description)].filter(Boolean).join(' · ') || null}
              onClick={() => use(item)} data-library-row={item.id} data-library-use=""
              side={(
                <RowSide onClick={(e) => preview(item, e.currentTarget)} disabled={busy}
                  aria-label={`${PREVIEW_LABEL} ${text(item.title)}, from the Template library`}>
                  {PREVIEW_LABEL}
                </RowSide>
              )} />
          ))}
        </div>
      )}
      {open && <TemplateDetailSheet item={open} onClose={() => setOpen(null)} navigate={navigate} busy={busy}
        landNote={landNote} returnFocusTo={openerRef} />}
    </section>
  )
}
