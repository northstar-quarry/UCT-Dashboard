/**
 * Today panel: today's note (P4a Task 4).
 *
 * One button. It does what the Notebook's Ctrl+Alt+D shortcut does: `openDailyNote` with the member's own
 * daily template (the `notebook_daily_template` preference), which opens today's note or makes it the first
 * time (the server keeps it to one per member per ET day), then the Notebook is opened on that note.
 *
 * The shortcut's handler (`openToday` in tabs/NotebookTab.jsx) is a closure over that tab's state and ends in
 * the tab's own `setSearchParams`, so it cannot be called from Today. The two calls it is made of are shared:
 * `openDailyNote` and `DAILY_TEMPLATE_PREF` come from lib/dailyNote.js. The way into the note is the same
 * deep link the app's other doors into a note use, `/journal?j2tab=notebook&note=<id>`.
 *
 * ⛔ One press, one request: a second press while the first is in flight does nothing (the shortcut's handler
 * holds the same guard), so a double click cannot ask for two. While it runs the button is disabled and
 * aria-busy, so the member sees that something is happening; the guard resets on success and on failure.
 * When the call says the member's chosen daily template is gone (`templateMissing`) the panel shows the
 * shortcut's sentence (DAILY_TEMPLATE_MISSING, lib/dailyNote.js, the one copy) and opens the note on a
 * second press, rather than navigating away and dropping the sentence. The shortcut's tree refresh after a
 * create is the Notebook's own and is not done from Today.
 * On a board the card shows what the note says so far (hooks/useDailyNote.js, a read that never makes one), so the
 * plan is in front of the member; with nothing written it says so. A failed read only leaves the button.
 * The day's page in the calendar has boxes of its own for the same day (DayReflection.jsx). Words in one of them are one line here,
 * which opens that page. Until 2026-12-31 a member who had written there read "Nothing written today yet." here.
 * ⛔ The failure sentence is fixed copy. The error the call threw is logged, never shown.
 */
import { useContext, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import useDailyNote from '../../../hooks/useDailyNote'
import useJ2DayDetail from '../../../hooks/useJ2DayDetail'
import useJ2SelectedAccount from '../../../hooks/useJ2SelectedAccount'
import usePreferences from '../../../../../hooks/usePreferences'
import {
  DAILY_FOLDER_NOTICE, DAILY_TEMPLATE_MISSING, DAILY_TEMPLATE_PREF, openDailyNote, queueNotebookNotice,
} from '../../../lib/dailyNote'
import { todayET } from '../../../lib/calendar'
import { effectiveDayBasis } from '../../../lib/dayBasis'
import { BoardPartContext } from '../../../lib/tabHotkey'
import p from '../../../components/pageParts.module.css'
import PanelFrame from './PanelFrame'
import styles from './panels.module.css'

/** The first line the member wrote on the day's page, by the order of its boxes. */
const firstWords = (day) => [day?.prepNotes, day?.midDayNotes, day?.recapNotes, day?.notes].map((t) => t?.trim().split('\n')[0]).find(Boolean)

export default function TodayNotePanel() {
  const onBoard = useContext(BoardPartContext)
  const today = onBoard ? todayET() : null
  const note = useDailyNote(today)
  const lines = Array.isArray(note?.lines) ? note.lines : []
  const navigate = useNavigate()
  const here = useLocation()
  const { prefs } = usePreferences()
  // Asked as the checklist beside it asks (ChecklistTodayPanel.jsx): one request for both.
  const { accountId, account } = useJ2SelectedAccount(onBoard)
  const day = useJ2DayDetail(today, accountId, effectiveDayBasis(account, prefs))
  const inCalendar = firstWords(day.notes)
  const blank = note !== undefined && !lines.length && !inCalendar && !day.isLoading && !day.failed
  const templateId = prefs?.[DAILY_TEMPLATE_PREF] || ''
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  // Set when the note opened but the member's daily template is gone: Today says so first, and the note opens
  // when they ask (the shortcut says it from inside the Notebook; leaving at once would lose the sentence).
  const [blankNoteId, setBlankNoteId] = useState(null)
  const openingRef = useRef(false)

  const goTo = (id) => navigate(`/journal?j2tab=notebook&note=${encodeURIComponent(id)}`)

  const open = async () => {
    if (openingRef.current) return
    openingRef.current = true
    setBusy(true)
    setFailed(false)
    setBlankNoteId(null)
    try {
      // Final fix I1: with the seed, like every Notebook door that can make today's note (one note, one shape: the
      // member's template and today's plan lines, written only into a note this press makes).
      // Follow-up A fix round 1 (I3): counted as today_door_used {journal_panel}.
      const { note, created, templateMissing } = await openDailyNote({ templateId, seedToday: true, door: 'journal_panel' })
      // Fix round 1 (finding 7): a NEW day's note lands in the Daily folder; the Notebook says so.
      if (created && !templateMissing) queueNotebookNotice(DAILY_FOLDER_NOTICE, { noteId: note.id })
      if (templateMissing) setBlankNoteId(note.id)
      else goTo(note.id)
    } catch (e) {
      console.error('[today] open daily note failed', e)
      setFailed(true)
    } finally {
      openingRef.current = false
      setBusy(false)
    }
  }

  return (
    <PanelFrame title="Today's note">
      {lines.length > 0 && (
        <div className={styles.noteLines} data-testid="today-note-lines">
          {lines.map((l, i) => <p key={i} data-kind={l.kind} data-done={l.done ? '' : undefined}>{l.text}</p>)}
        </div>
      )}
      {inCalendar && (
        <Link className={styles.inCalendar} to={`/journal-2-0/calendar/${today}`} state={{ from: here.pathname + here.search }}>
          <span>In the calendar:</span> <span>{inCalendar}</span>
        </Link>
      )}
      {blank && <p className={`${styles.muted} ${styles.noteBlank}`}>Nothing written today yet.</p>}
      <button type="button" className={p.btn} onClick={open} disabled={busy} aria-busy={busy ? 'true' : undefined}>
        {note === null ? <>Start today&apos;s note</> : <>Open today&apos;s note</>}
      </button>
      {failed && (
        <p role="alert" className={`${p.wrong} ${styles.noteSaid}`}>Couldn&apos;t open today&apos;s note. Try again.</p>
      )}
      {blankNoteId && (
        <div role="status" className={styles.noteSaid}>
          <p className={styles.muted}>{DAILY_TEMPLATE_MISSING}</p>
          <button type="button" className={p.btn} onClick={() => goTo(blankNoteId)}>Open the note</button>
        </div>
      )}
    </PanelFrame>
  )
}
