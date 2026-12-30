// app/src/components/chart/pane/ChartNoteStrip.jsx
//
// The strip under the chart: one plain line per note, "Why" for the full text, "N more" for the rest.
//
// ⛔ IT NEVER MOVES THE CHART WHILE THE CHART UPDATES. The space it takes in the pane is `lines` rows, decided by the
// saved scripts on the chart (`AttachedPineDisclosures.jsx`), never by the notes of the moment. A note that comes or goes
// changes what is inside that space; an opened note or the full list grows UPWARD over the chart, and closes again.
//
// ⛔ THE FULL TEXT IS ALWAYS IN THE PAGE (hidden until asked for), word for word: it is the honest record.
import { memo, useId } from 'react'
import { TIER } from './plainChartNotes.js'
import { lineCountOf, namesText, sameNotes } from './chartNoteList.js'
import { useWidgetChoice } from '../widgetChoices'
import styles from './AttachedPineDisclosures.module.css'

export const MAX_LINES = 3
/** A present text longer than this has more to read than its line can hold. */
const LONG_TEXT = 110
const cx = (...c) => c.filter(Boolean).join(' ')

function NoteRow({ note, id, open, onToggle, onRetry, className, hidden }) {
  const { short, text, fulls, by, retry } = note
  const who = namesText(by)
  // no plain line: the present text is the line, and "Why" lets all of it be read
  const canOpen = short !== null || text.length > LONG_TEXT
  return (
    <li className={className} hidden={hidden} data-note={note.id || 'present-text'}>
      <div className={styles.row}>
        <p className={cx(styles.line, open && styles.lineOpen)} id={short === null ? id : undefined}
          data-note-line={short !== null ? '' : undefined} data-note-full={short === null ? '' : undefined}>
          {short !== null ? <>{who ? <b className={styles.who}>{who}: </b> : null}{short}</> : fulls.join(' ')}
        </p>
        {retry.length ? (
          <button type="button" className={styles.retry} onClick={() => onRetry(retry)}>Retry</button>
        ) : null}
        {canOpen ? (
          <button type="button" className={styles.why} aria-expanded={open} aria-controls={id}
            aria-label={`Why: ${who ? `${who}, ` : ''}${short !== null ? short : 'full note'}`} onClick={onToggle}>Why</button>
        ) : null}
      </div>
      {short !== null ? (
        <div id={id} className={styles.full} hidden={!open}>
          {by.length > 2 ? <p>{`On ${by.slice(0, -1).join(', ')} and ${by[by.length - 1]}.`}</p> : null}
          {fulls.map((f) => <p key={f} data-note-full="">{f}</p>)}
        </div>
      ) : null}
    </li>
  )
}

function ChartNoteStrip({ notes, lines, onRetry }) {
  const uid = useId()
  const [all, setAll] = useWidgetChoice('notes.all', false)
  const [open, setOpen] = useWidgetChoice('notes.open', () => new Set())
  const toggle = (key) => setOpen((was) => {
    const next = new Set(was)
    if (!next.delete(key)) next.add(key)
    return next
  })
  const rows = Math.min(MAX_LINES, Math.max(1, lines))
  const space = { '--note-lines': rows }
  if (!notes.length) return <div className={styles.slot} style={space} data-testid="pine-notes-space" aria-hidden="true" />

  const lined = lineCountOf(notes)
  const total = notes.length
  const shown = Math.min(rows, lined)
  const more = (visible) => (visible ? `${total - visible} more` : total === 1 ? 'About this indicator' : `About (${total})`)
  // touch shows one 44 px row whatever the pane holds, so its count is its own (the stylesheet picks which one is read)
  const shownTouch = Math.min(1, lined)
  const grown = all || notes.some((n) => open.has(n.key))
  const onKeyDown = (e) => {
    if (e.key !== 'Escape' || !grown) return
    e.stopPropagation()
    setAll(false)
    setOpen(new Set())
  }
  return (
    <div className={styles.slot} style={space}>
      <div className={cx(styles.panel, grown && styles.panelGrown)} onKeyDown={onKeyDown} role="group" aria-label="Notes about this chart">
        <ul data-testid="pine-attached-disclosures" id={`${uid}list`} className={styles.notes}>
          {notes.map((n, i) => {
            const about = n.tier === TIER.ABOUT
            const isOpen = open.has(n.key)
            return (
              <NoteRow key={n.key} note={n} id={`${uid}n${i}`} open={isOpen} onToggle={() => toggle(n.key)} onRetry={onRetry}
                hidden={!all && !isOpen && (about || i >= shown)}
                className={cx(styles.note, !all && !isOpen && i >= shownTouch && styles.notOnTouch)} />
            )
          })}
        </ul>
        {total > shownTouch ? (
          <button type="button" data-testid="pine-notes-more" className={cx(styles.more, !all && total <= shown && styles.touchOnly)}
            aria-expanded={all} aria-controls={`${uid}list`} onClick={() => { setAll(!all); if (all) setOpen(new Set()) }}>
            {all ? 'Show less' : (
              <>
                <span className={styles.pointerText}>{more(shown)}</span>
                <span className={styles.touchText} data-testid="pine-notes-more-touch">{more(shownTouch)}</span>
              </>
            )}
          </button>
        ) : null}
      </div>
    </div>
  )
}

/** ⛔ Draws again only when a note, or the space, changed BY VALUE: the pane above re-renders on a live tick. */
export default memo(ChartNoteStrip, (a, b) => a.lines === b.lines && a.onRetry === b.onRetry && sameNotes(a.notes, b.notes))
