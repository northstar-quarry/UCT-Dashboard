import { useEffect, useMemo, useState } from 'react'
import { useIsPhone } from '../../../../hooks/useBreakpoint'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import { SaveFailed } from '../LoadFailed'
import { buildMonthGrid, monthLabel, dowLabels, todayET, monthOffset } from '../../lib/calendar'
import { useOptimisticNoteProperty } from '../../lib/useOptimisticNoteProperty'
import BlockedBadge from './BlockedBadge'
import { ComputedChips } from './ComputedValue'
import { PeriodNav, Unscheduled } from './NoteViewParts'
import v from './noteViews.module.css'
import styles from './NoteCalendarView.module.css'

/**
 * Calendar view — the notes of the current selection laid on a month grid by
 * one `date` property. The fourth of Notion's core views, after list, table
 * and board.
 *
 * ⛔ THE MONTH GRID IS NOT REDERIVED HERE. `buildMonthGrid` / `monthLabel` /
 * `dowLabels` / `todayET` / `monthOffset` already exist in
 * `journal-2-0/lib/calendar.js` and are what the Journal's own Calendar tab
 * runs on. A second implementation of "what does September look like" is a
 * second authority over one value, and the half that would drift first is
 * `todayET` — which is deliberately Intl-based so it stays correct across DST
 * rather than being `new Date()` with a hand-rolled offset.
 *
 * ⛔ A DATE PROPERTY IS A FREE-FORM STRING. `note_properties` validates only
 * that it is a non-empty string — there is no format check server-side — so a
 * value can be anything. This parses STRICTLY (a leading `YYYY-MM-DD`, which
 * is what the app's own date input produces) and puts everything else in
 * Unscheduled, VISIBLE. The alternative, `new Date(value)`, is worse in the
 * quiet direction: it parses a bare date as UTC, so a member in ET would watch
 * notes land on the previous day.
 *
 * ⛔ UNSCHEDULED NOTES ARE SHOWN, NEVER DROPPED. Same ruling as the board's
 * "No value" column and the graph's unlinked nodes: a note with no review date
 * is exactly what a member opens this view to notice.
 *
 * ⛔⛔ RESCHEDULING GOES THROUGH `useOptimisticNoteProperty`, THE SAME ONE
 * WORD THE BOARD USES. It owns the fork-safety (`settleNoteWrite`), the
 * merge-not-replace body, the blocked-note refusal and the override expiry.
 * ⚰️ This view shipped read-only for exactly one reason — a second copy of
 * that write path is a fork guard that can be mutation-proved in neither copy.
 * The hook was extracted first; only then did dragging arrive.
 *
 * ⛔ DRAG IS AN ENHANCEMENT, NOT THE ONLY PATH, AND THE KEYBOARD PATH IS REAL.
 * HTML5 drag never fires on touch, so on a phone (and for anyone using a
 * keyboard) the way to move a note is to click its chip, which opens the note
 * where the date property is editable in the properties section. That is an
 * equivalent path, which is what WCAG 2.1.1 actually asks for — not a second
 * date picker bolted onto every one of 35 day cells.
 */

/** A leading YYYY-MM-DD, or null. Deliberately strict — see the header. */
export function noteDateKey(note, def) {
  if (!def) return null
  const raw = note?.propertiesJson?.[def.id]
  if (typeof raw !== 'string') return null
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw.trim())
  if (!m) return null
  const [, y, mo, d] = m
  const mi = Number(mo)
  const di = Number(d)
  // A well-formed-looking string can still be nonsense (2026-13-40). Reject it
  // rather than render a cell nobody can reach.
  if (mi < 1 || mi > 12 || di < 1 || di > 31) return null
  return `${y}-${mo}-${d}`
}

/** "Thursday, December 24". Built from the parts, at noon UTC, so no time zone can move the day. */
export function dayInWords(ymd) {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' })
}
const weekday = (short) => short[0] + short.slice(1).toLowerCase()

/** Date properties are the only ones that can lay out a calendar. */
export function datedDefs(propertyDefs) {
  return (propertyDefs || []).filter((d) => d.type === 'date')
}

export default function NoteCalendarView({
  notes, propertyDefs, onOpenNote, blockedNoteIds, onChanged,
  initialDatePropertyId = null, onDatePropertyChange,
}) {
  const defs = useMemo(() => datedDefs(propertyDefs), [propertyDefs])
  const phone = useIsPhone()   // the month shows dots, and the notes are listed under it
  const [dragOver, setDragOver] = useState(null)
  const { setProperty, overrideFor, isBusy, error } = useOptimisticNoteProperty({
    notes, blockedNoteIds, onChanged,
  })

  // Seeded from a saved view; see the board's twin of this comment.
  const [pickedId, setPickedId] = useState(initialDatePropertyId)
  const def = useMemo(() => {
    if (!defs.length) return null
    if (pickedId) return defs.find((d) => d.id === pickedId) || defs[0]
    // Open on a property the notes actually carry, not on an empty month.
    const used = defs.find((d) => (notes || []).some((n) => noteDateKey(n, d)))
    return used || defs[0]
  }, [defs, pickedId, notes])

  // Report the RESOLVED date property, not the picked one.
  useEffect(() => {
    if (onDatePropertyChange) onDatePropertyChange(def?.id || null)
  }, [def, onDatePropertyChange])

  const today = todayET()
  const [cursor, setCursor] = useState(() => ({
    year: Number(today.slice(0, 4)),
    month: Number(today.slice(5, 7)),
  }))

  const { byDate, unscheduled } = useMemo(() => {
    const map = {}
    const none = []
    for (const n of notes || []) {
      const ov = overrideFor(n.id)
      // An override of null means "just unscheduled"; a string is the new day.
      const key = ov !== undefined ? ov : noteDateKey(n, def)
      if (!key) { none.push(n); continue }
      ;(map[key] = map[key] || []).push(n)
    }
    return { byDate: map, unscheduled: none }
  }, [notes, def, overrideFor])

  const weeks = useMemo(
    () => buildMonthGrid(cursor.year, cursor.month),
    [cursor.year, cursor.month],
  )

  // How many dated notes fall OUTSIDE the month on screen. Without this the
  // member reads an empty month as "I have nothing scheduled".
  const elsewhere = useMemo(() => {
    const prefix = `${cursor.year}-${String(cursor.month).padStart(2, '0')}`
    return Object.entries(byDate)
      .filter(([k]) => !k.startsWith(prefix))
      .reduce((sum, [, list]) => sum + list.length, 0)
  }, [byDate, cursor])

  // The phone's list under the month: this month's days that hold notes, in order.
  const monthDays = useMemo(() => {
    const prefix = `${cursor.year}-${String(cursor.month).padStart(2, '0')}`
    return Object.entries(byDate).filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1))
  }, [byDate, cursor])

  if (!defs.length) {
    return <p className={v.empty}>The calendar places notes by a date property. Add one to a note, such as Review date, and it shows here.</p>
  }

  const go = (delta) => setCursor((c) => monthOffset(c.year, c.month, delta))
  const blocked = blockedNoteIds || new Set()

  const isCurrentMonth = cursor.year === Number(today.slice(0, 4)) && cursor.month === Number(today.slice(5, 7))

  const drop = (ev, dateOrNull) => {
    ev.preventDefault()
    setDragOver(null)
    const id = ev.dataTransfer.getData('text/plain')
    const note = (notes || []).find((n) => n.id === id)
    if (!note || !def) return
    if (noteDateKey(note, def) === dateOrNull) return
    setProperty(note, def.id, dateOrNull)
  }

  const chip = (n) => {
    const isBlocked = blocked.has?.(n.id)
    return (
      <button
        key={n.id}
        type="button"
        draggable={!isBlocked}
        onDragStart={(ev) => ev.dataTransfer.setData('text/plain', n.id)}
        className={v.chip}
        aria-busy={isBusy(n.id) || undefined}
        title={n.title || 'Untitled'}
        onClick={() => onOpenNote && onOpenNote(n)}
      >
        {/* ⛔ The mark is drawn, not left to the `title` alone: a hover does not exist on touch. */}
        {isBlocked && <BlockedBadge compact className={styles.chipMark} />}
        {n.title || 'Untitled'}
        <ComputedChips computed={n.computed} className={styles.chipComputed} />
      </button>
    )
  }

  const month = monthLabel(cursor.year, cursor.month)
  return (
    <div className={v.view}>
      <div className={v.bar}>
        <PeriodNav unit="month" label={month} onStep={go} away={!isCurrentMonth}
          onToday={() => setCursor({ year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) })} />
        {elsewhere > 0 && <span className={v.note}>{elsewhere} in other months</span>}
        <span className={v.barEnd}>
          <span className={v.by}>
            By
            {defs.length > 1
              ? <ChoiceMenu ariaLabel="Place notes by" value={def?.id || ''} onChange={setPickedId}
                  options={defs.map((d) => ({ value: d.id, label: d.name }))} />
              : <span data-calendar-by="">{def?.name}</span>}
          </span>
        </span>
      </div>
      <SaveFailed message={error} />

      {/* On a phone the whole month fits: a day with notes shows a dot, and the notes themselves are listed by day
          under the month. */}
      <div className={styles.grid} role="grid" aria-label={month}>
        <div className={styles.dowRow} role="row">
          {dowLabels().map((d) => (
            <div key={d} className={styles.dow} role="columnheader">{weekday(d)}</div>
          ))}
        </div>
        {weeks.map((week, wi) => (
          <div key={wi} className={styles.week} role="row">
            {week.map((cell, ci) => {
              if (!cell) return <div key={ci} className={styles.padCell} role="gridcell" />
              const dayNotes = byDate[cell.date] || []
              const isToday = cell.date === today
              return (
                <div
                  key={cell.date}
                  role="gridcell"
                  data-day={cell.date}
                  aria-current={isToday ? 'date' : undefined}
                  aria-label={phone && dayNotes.length ? `${dayInWords(cell.date)}, ${dayNotes.length} ${dayNotes.length === 1 ? 'note' : 'notes'}` : dayInWords(cell.date)}
                  className={`${styles.cell} ${isToday ? styles.cellToday : ''} ${dragOver === cell.date ? styles.cellOver : ''}`}
                  onDragOver={(ev) => { ev.preventDefault(); setDragOver(cell.date) }}
                  onDragLeave={() => setDragOver((d) => (d === cell.date ? null : d))}
                  onDrop={(ev) => drop(ev, cell.date)}
                >
                  <span className={styles.dayNum}>{cell.day}</span>
                  {phone
                    ? dayNotes.length > 0 && <span className={styles.dayDot} aria-hidden="true" data-day-dot="" />
                    : dayNotes.map((n) => chip(n))}
                </div>
              )
            })}
          </div>
        ))}
      </div>

      {phone && monthDays.length > 0 && (
        <section className={styles.agenda} aria-label={`Notes in ${month}`}>
          {monthDays.map(([date, list]) => (
            <div key={date} className={styles.agendaDay}>
              <h3 className={v.looseHead}>{dayInWords(date)}</h3>
              {list.map((n) => chip(n))}
            </div>
          ))}
        </section>
      )}

      {/* ⛔ ALWAYS RENDERED: it is the drop target that CLEARS a date, so with it gone a note could only be unscheduled
          while another one already was. */}
      <Unscheduled notes={unscheduled} chip={chip}
        empty={phone ? 'Every note has a date.' : 'Every note has a date. Drag one here to clear its date.'}
        className={dragOver === '__unsched__' ? styles.cellOver : ''}
        onDragOver={(ev) => { ev.preventDefault(); setDragOver('__unsched__') }}
        onDragLeave={() => setDragOver((d) => (d === '__unsched__' ? null : d))}
        onDrop={(ev) => drop(ev, null)} />
    </div>
  )
}
