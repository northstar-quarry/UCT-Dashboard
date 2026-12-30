/**
 * Wave 6 (lane E, item 6) — the Timeline view, the Notebook's sixth view mode.
 *
 * Notes on a horizontal time axis (created / updated / a date property), zoomed
 * by week, month or quarter, in lanes by folder or tag. Layout is the pure
 * `lib/timeline.js`; this component draws it and owns the controls.
 *
 * ⛔ READ-ONLY IN v1, like the calendar view was, and for the same reason: a
 * drag that moves a note in time is a NOTE WRITE, and every write door needs the
 * `settleNoteWrite` treatment (the calendar only gained drag after the shared
 * `useOptimisticNoteProperty` existed). A chip OPENS the note, where the date is
 * editable — an equivalent path for keyboard and touch.
 *
 * ⛔ SAVEABLE: it REPORTS its settings up (`onSettingsChange`) so a saved view
 * stores them — `timeBy` as a property ID when it is a property, so a rename
 * cannot break the view — and restores from `initialSettings`.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import useJ2NoteFolders from '../../hooks/useJ2NoteFolders'
import { todayET } from '../../lib/calendar'
import { datedDefs } from './NoteCalendarView'
import LockedGlyph from './LockedGlyph'
import {
  DEFAULT_TIMELINE, TIMELINE_GROUPS, TIMELINE_ZOOMS, layoutTimeline, shiftAnchor, timelineFocusBucketKey,
} from '../../lib/timeline'
import { PeriodNav, Unscheduled } from './NoteViewParts'
import v from './noteViews.module.css'
import styles from './NoteTimelineView.module.css'

const ZOOM_LABEL = { week: 'Week', month: 'Month', quarter: 'Quarter' }
const GROUP_LABEL = { folder: 'Folder', tag: 'Tag' }

function sanitize(settings, dateDefs) {
  const s = { ...DEFAULT_TIMELINE, ...(settings || {}) }
  if (!TIMELINE_ZOOMS.includes(s.zoom)) s.zoom = DEFAULT_TIMELINE.zoom
  if (!TIMELINE_GROUPS.includes(s.groupBy)) s.groupBy = DEFAULT_TIMELINE.groupBy
  const validTime = s.timeBy === 'created' || s.timeBy === 'updated' || dateDefs.some((d) => d.id === s.timeBy)
  if (!validTime) s.timeBy = DEFAULT_TIMELINE.timeBy
  return s
}

export default function NoteTimelineView({
  notes = [], propertyDefs = [], onOpenNote, initialSettings = null, onSettingsChange, today = todayET,
}) {
  const dateDefs = useMemo(() => datedDefs(propertyDefs), [propertyDefs])
  const defsById = useMemo(() => new Map(dateDefs.map((d) => [d.id, d])), [dateDefs])
  const [settings, setSettings] = useState(() => sanitize(initialSettings, dateDefs))
  const [anchor, setAnchor] = useState(() => today())
  const { folders } = useJ2NoteFolders()
  const folderName = useMemo(() => {
    const byId = new Map((folders || []).map((f) => [f.id, f.name]))
    return (id) => byId.get(id)
  }, [folders])

  // Report the RESOLVED settings (what is drawn), so a save stores exactly this.
  useEffect(() => { onSettingsChange?.(settings) }, [settings]) // eslint-disable-line react-hooks/exhaustive-deps

  const layout = useMemo(
    () => layoutTimeline(notes, { ...settings, anchor, defsById, folderName }),
    [notes, settings, anchor, defsById, folderName],
  )
  const set = (patch) => setSettings((prev) => ({ ...prev, ...patch }))
  const unit = { week: 'week', month: 'month', quarter: 'quarter' }[settings.zoom]

  const isToday = anchor === today()

  // Wave 10 lane DR-F (D-9): the axis opened at its first bucket (day 1 of the
  // month) with no auto-scroll, so a month whose activity sits near its end
  // read as empty until the member scrolled the whole width by hand. Keyed on
  // the WINDOW's own bounds, not `notes` or `layout` as a whole, so this fires
  // on the initial mount and on a real range change (zoom, Previous/Next,
  // Today) and nowhere else -- a data refresh inside the same window, or the
  // member's own manual scroll, is never fought. `timelineFocusBucketKey`
  // (lib/timeline.js) is the pure decision: today's own bucket, or -- when the
  // member has paged away and today is not in this window -- the bucket
  // holding the most recent activity actually placed in it.
  const scrollerRef = useRef(null)
  useEffect(() => {
    const key = timelineFocusBucketKey(layout, today())
    if (!key) return
    const root = scrollerRef.current
    if (!root) return
    const target = root.querySelector(`[data-bucket-key="${key}"]`)
    target?.scrollIntoView?.({ inline: 'center', block: 'nearest' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout.window.start, layout.window.end, layout.window.zoom])

  const chip = (n) => (
    <button key={n.id} type="button" className={v.chip} title={n.title?.trim() || 'Untitled'} onClick={() => onOpenNote?.(n)}>
      {n.title?.trim() || 'Untitled'}
      <LockedGlyph note={n} />
    </button>
  )

  return (
    <div className={v.view}>
      <div className={v.bar}>
        <PeriodNav unit={unit} label={layout.window.label} away={!isToday}
          onStep={(by) => setAnchor((a) => shiftAnchor(a, settings.zoom, by))} onToday={() => setAnchor(today())} />
        <span className={v.barEnd}>
          <span className={v.by}>
            By
            <ChoiceMenu ariaLabel="Place notes by" value={settings.timeBy} onChange={(timeBy) => set({ timeBy })}
              options={[{ value: 'updated', label: 'Last updated' }, { value: 'created', label: 'Created' },
                ...dateDefs.map((d) => ({ value: d.id, label: d.name }))]} />
          </span>
          <span className={v.by}>
            Group by
            <ChoiceMenu ariaLabel="Group notes by" value={settings.groupBy} onChange={(groupBy) => set({ groupBy })}
              options={TIMELINE_GROUPS.map((g) => ({ value: g, label: GROUP_LABEL[g] }))} />
          </span>
          <ChoiceMenu ariaLabel="Zoom" title="How much time is shown" value={settings.zoom} onChange={(zoom) => set({ zoom })}
            options={TIMELINE_ZOOMS.map((z) => ({ value: z, label: ZOOM_LABEL[z] }))} />
        </span>
      </div>

      {layout.lanes.length === 0 ? (
        <p className={v.empty}>{`No notes in this ${unit}.`}</p>
      ) : (
        <div className={styles.scroller} ref={scrollerRef}>
          <table className={styles.grid}>
            <caption className={styles.srOnly}>{`Notes by ${GROUP_LABEL[settings.groupBy].toLowerCase()}, ${layout.window.label}`}</caption>
            <thead>
              <tr>
                <th scope="col" className={styles.laneHead}><span className={styles.srOnly}>{GROUP_LABEL[settings.groupBy]}</span></th>
                {layout.window.buckets.map((b) => (
                  <th key={b.key} scope="col" className={styles.colHead} data-bucket-key={b.key}>{b.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {layout.lanes.map((lane) => (
                <tr key={lane.key}>
                  <th scope="row" className={styles.laneHead}>{lane.label}</th>
                  {layout.window.buckets.map((b) => (
                    <td key={b.key} className={styles.cell}>
                      <div className={styles.cellNotes}>{(lane.cells[b.key] || []).map(chip)}</div>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {layout.outside > 0 && (
        <p className={v.note}>{`${layout.outside} more ${layout.outside === 1 ? 'note is' : 'notes are'} outside this ${unit}.`}</p>
      )}
      <Unscheduled notes={layout.unscheduled} chip={chip} />
    </div>
  )
}
