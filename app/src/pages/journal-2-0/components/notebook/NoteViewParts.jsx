// What the calendar and the timeline share: the way through time, and the notes that have no date.
import { useRef, useState } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import { TOOLBAR_ICON } from '../../lib/notebookIcons'
import p from './library/parts.module.css'
import v from './noteViews.module.css'

/** "‹ December 2026 ›", and the way back to today while something else is shown (`away`). */
export function PeriodNav({ unit, label, away, onStep, onToday }) {
  const nextRef = useRef(null)
  return (
    <>
      <span className={v.nav}>
        <button type="button" className={`${p.btn} ${p.icon}`} onClick={() => onStep(-1)} aria-label={`Previous ${unit}`}>
          <UIcon name="chevronLeft" {...TOOLBAR_ICON} />
        </button>
        <span className={v.period} aria-live="polite">{label}</span>
        <button type="button" ref={nextRef} className={`${p.btn} ${p.icon}`} onClick={() => onStep(1)} aria-label={`Next ${unit}`}>
          <UIcon name="chevronRight" {...TOOLBAR_ICON} />
        </button>
      </span>
      {away && (
        // The button leaves with the press, so focus stays beside it.
        <button type="button" className={`${p.btn} ${p.ghost}`} onClick={() => { onToday(); nextRef.current?.focus() }}>Today</button>
      )}
    </>
  )
}

const FIRST = 12

/** The notes with no date, the first dozen until the rest are asked for. `chip(note)` draws one; `empty` says what the
 *  place is for while there is none; the other props are the drop's. */
export function Unscheduled({ notes, chip, empty = null, className = '', ...drop }) {
  const [all, setAll] = useState(false)
  if (!notes.length && !empty) return null
  const shown = all ? notes : notes.slice(0, FIRST)
  return (
    <section className={`${v.loose} ${className}`} aria-label="Unscheduled" {...drop}>
      <h3 className={v.looseHead}>Unscheduled{notes.length > 0 && <span className={v.count}>{notes.length}</span>}</h3>
      {notes.length ? <div className={v.looseList}>{shown.map(chip)}</div> : <p className={v.note}>{empty}</p>}
      {shown.length < notes.length && (
        <button type="button" className={`${p.btn} ${p.ghost}`} onClick={() => setAll(true)}>{`Show all ${notes.length}`}</button>
      )}
    </section>
  )
}
