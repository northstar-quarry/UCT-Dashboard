// Audit 2026-11-05, spec S15 (mockup M1) and S18: the Today home -- the reason to open the Notebook every morning.
// Notebook simplify, Task 5: it is the "Daily brief" now, an optional page (`?view=today`, the folders panel's "Daily
// brief" row). The Notebook opens on the notes list; this page no longer offers "Open the Notebook on" or a Research
// home link. Below the cards it carries two of Research home's boxes, folded: "Reporting soon" and "Passed setups"
// (each only while its switch is on; folded, a box is not mounted and reads nothing).
// Go-live wave 1: three more of Research home's pieces live here. The Notices box sits at the top of the cards (it
// renders nothing when there is nothing to tell), and "Needs review" and "Notes on your open positions" sit after the
// cards, each drawn only when it has rows.
//
// ⛔⛔ ONE REQUEST FOR THE CARDS. The phase cards are `GET /api/j2/notes/today?make=0` (notebook_today.py): today's note
// (READ, never made: simplify pass 2, B1), the setups near entry, the member's names,
// what is open from yesterday, on this day, the market line and the ET session. The cards never fetch on mount (the
// auth gate serialises every lazy read behind it); a card's own ask (adding names, writing the recap) runs only when
// the member presses it. The two review sections read `GET /api/j2/notebook/home` (useNotebookHome) only AFTER that
// read has answered, so they never delay a card; the Notices box makes its own two reads (NoticesBox.jsx).
//
// The page is a lazy view (tabs/NotebookTab.jsx `lazyView`), and one of the first-open byte budget's roots
// (docs/notebook/perf-budgets.json): its bytes count.
//
// ⛔ NOTHING SHIFTS (simplify pass 2, fix round 1). How many cards the answer draws is not known until it lands (B2 hides
// the empty ones), so while the read is in flight the page draws the header and ONE skeleton (the plan card's), and
// NOTHING below the grid: the first-run slot and the folded boxes wait for the answer (or its failure), as the note
// sections always did. Nothing that is on screen before the read sits under a grid that then changes height.
//
// ⛔ ONLY WHAT IT HAS (simplify pass 2, B2 to B5). A card with nothing to show is not drawn: "Open from yesterday" and
// "On this day" when empty, "Today's plan" when it has no open lines, and a figure the member's plan does not include.
// Two asks stay, compact (a heading, one line, the field): no names asks for them (EmptyNamesAsk), no setups asks for
// the first plan (FirstPlanAsk). When nothing else is drawn, one quiet line says what will show here (NOTHING_YET). A
// section that could not be read is still said, with a retry (M7). The teaching sentences the empty cards used to carry
// are in Help (Support.jsx, the Notebook getting-started answer).
//
// ⛔ THE HEADER'S ONE BUTTON (B4) is "Today's note", the name that note has everywhere: it opens the note, made by the
// press when there is none yet (NotebookTab's one daily-note door, which the folders panel and Ctrl+Alt+D use too). While
// the note is in Trash the button gives way to Restore / "Start a fresh one". Quick capture (the palette), All notes (the
// panel) and + New (the list) have their own doors.
//
// Two columns on a desktop, one on touch, always read in the session's order: down the first column, then the second.
// Where the second one starts (`splitAt`) leaves the two about as tall as each other.
//
// The cards' ORDER follows the ET session (`cardOrder`): the plan first before the open, the setups and names during
// the session, and after the close the recap first (S18, from 16:05 ET on a session day).
import { Suspense, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { Link, useLocation } from 'react-router-dom'
import useSWR from 'swr'
import usePreferences from '../../../../hooks/usePreferences'
import { useIsDesktop } from '../../../../hooks/useBreakpoint'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import LoadFailed from '../LoadFailed'
import CollapsibleSection from '../CollapsibleSection'
import EmptyNamesAsk from './EmptyNamesAsk'
import FirstPlanAsk from './FirstPlanAsk'
import { FirstRunInlineSlot } from './FirstRunGate'
import lazyChunk, { importWithOneRetry } from '../../lib/lazyChunk'
import { isChunkLoadError } from '../../../../utils/lazyWithRetry'
import { ACTION_UNAVAILABLE, RELOAD_TO_RECOVER, pageReload } from '../../lib/heldModule'
import { DAILY_FOLDER_NOTICE, openDailyNote } from '../../lib/dailyNote'
import { TODAY_READ_URL } from '../../lib/todayHome'
import { firstRunInlineIsDue } from '../../lib/firstRun'
import { starterPacksEnabled } from '../../lib/starterPacksFlag'
import { TIPS_PREF } from '../../lib/notebookTips'
import { reviewDraftsEnabled } from '../../lib/reviewDraftsFlag'
import { invalidateNoteViews } from '../../lib/offline/invalidateNoteViews'
import { NOTEBOOK_EVENTS, trackNotebookEvent } from '../../lib/notebookTelemetry'
import { FROM_DAILY_BRIEF, SETUPS_BOARD_PATH } from '../../lib/setupsBoardLink'
import { earningsPrepEnabled } from '../../lib/earningsPrepShared'
import { passedSetupsEnabled } from '../../lib/researchCapture'
import { NOTEBOOK_PREP_HASH } from '../../lib/notebookDoors'
import {
  getRegistryTourClosedCount, getRegistryTourWanted, hasPendingRegistryTourOpen, subscribeRegistryTourClosed,
  subscribeRegistryTourWanted,
} from './onboarding/tourRegistryControl'
import UIcon from '../../../../components/ui/UIcon'
import s from './page.module.css'
import styles from './TodayHome.module.css'

// Research home's two boxes, fetched only while their switch is on and the member opens them.
const ReportingSoon = lazyChunk(() => import('./ReportingSoon'))
const PassedSetups = lazyChunk(() => import('./PassedSetups'))
// Go-live wave 1, fix round 1: Research home's two note sections, a chunk of their own (TodayHomeNotes.jsx).
const HomeNotes = lazyChunk(() => import('./TodayHomeNotes'))
// Fix round 1: the Notices box's panel (the Journal Today panel, its own boundary inside) is fetched when the brief
// draws it, not with the brief (it renders nothing until it lands, and nothing with nothing to tell).
const NoticesPanel = lazyChunk(() => import('../../surfaces/today/panels/NoticesPanel'))

/** S18's button, verbatim. */
export const RECAP_ACTION = "Write today's recap (about 1 minute)"
export const RECAP_WRITTEN = "Today's recap is in today's note."
/** I3: the plan card when today's note is in the Trash (the coordinator's ruling, verbatim). */
export const TRASHED_NOTE = "Today's note is in Trash."
export const RESTORE_ACTION = 'Restore'
export const FRESH_ACTION = 'Start a fresh one'
/** The header's one button: the name the day's note has everywhere, and what it reads while a press runs. */
export const NOTE_ACTION = "Today's note"
export const OPENING_ACTION = 'Opening…'
/** B5: the one quiet line when no card has anything to show. Final fix M1: "Today's plan" (the card's own name), not
 *  "Your plan", which read as the chart plan the setups ask right under it asks for. Single-quoted with the typographic
 *  apostrophe, as the recap card's line is: the fin walk reads this constant with a single-quote pattern. */
export const NOTHING_YET = 'Nothing for today yet. Today’s plan, the setups near your entry and your names will show here.'
/** B3: the names ask's one line on the brief (EmptyNamesAsk's full sentence is the widgets'). */
export const NAMES_ASK_LINE = 'Add the tickers you watch, and your earnings and plan will follow them.'
/** What is drawn while the read is in flight: one skeleton, the plan card's (fix round 1). The answer replaces it,
 *  and nothing below the grid is drawn until then, so a short answer moves nothing that was on screen. */
export const SKELETON_ORDER = Object.freeze(['plan'])
/** The cards, in each ET session's order (S15). `recap` is drawn only when the server offers it (S18). */
export const CARD_ORDER = Object.freeze({
  premarket: ['plan', 'setups', 'names', 'yesterday', 'onThisDay'],
  open: ['setups', 'names', 'plan', 'yesterday', 'onThisDay'],
  after_close: ['recap', 'plan', 'yesterday', 'names', 'setups', 'onThisDay'],
  closed: ['plan', 'yesterday', 'onThisDay', 'setups', 'names'],
})

export function cardOrder(session, { recapOn = true } = {}) {
  const order = CARD_ORDER[session?.phase] || CARD_ORDER.premarket
  return order.filter((c) => c !== 'recap' || (recapOn && session?.recap === true))
}

const PHASE_LABEL = { premarket: 'Pre-market', open: 'Market open', after_close: 'After the close', closed: 'Market closed' }

/** The ET clock's phase before the server has answered, so the skeleton is already in the right order. */
function etParts(now = new Date()) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  })
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]))
  return { weekday: p.weekday, hour: Number(p.hour), minute: Number(p.minute) }
}

export function clientSession(now = new Date()) {
  const { weekday, hour, minute } = etParts(now)
  const hm = hour * 60 + minute
  const phase = weekday === 'Sat' || weekday === 'Sun' ? 'closed'
    : hm < 570 ? 'premarket' : hm < 960 ? 'open' : 'after_close'
  return { phase, recap: phase === 'after_close' && hm >= 965 }
}

const inWords = (iso, opts) => {
  const d = new Date(`${iso}T12:00:00Z`)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' })
}
const fmtDay = (iso) => inWords(iso, { weekday: 'long', month: 'long', day: 'numeric' })
const fmtShortDay = (iso) => inWords(iso, { month: 'short', day: 'numeric', year: 'numeric' })

function fmtToOpen(min) {
  if (!Number.isFinite(min) || min <= 0) return null
  const h = Math.floor(min / 60)
  const m = min % 60
  return `${h ? `${h} h ` : ''}${m} m to the open`
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v)
const fmtPct = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%`
const tone = (v) => (isNum(v) ? (v > 0 ? styles.up : v < 0 ? styles.dn : '') : '')
const joined = (...parts) => parts.filter(Boolean).join(' · ')

/** How many of the cards stand in the first column: `rows` is each card's height in rows, in order. */
export function splitAt(rows) {
  const total = rows.reduce((a, b) => a + b, 0)
  let at = rows.length
  let gap = total
  let sum = 0
  rows.forEach((r, i) => {
    sum += r
    if (Math.abs(total - 2 * sum) < gap) { gap = Math.abs(total - 2 * sum); at = i + 1 }
  })
  return at
}

/** A card's height in rows: its heading and its edges are about two, then what it lists. */
function cardRows(id, data) {
  const n = {
    plan: data.todayNote?.items, setups: data.setups?.rows, names: data.names?.rows, yesterday: data.openFromYesterday?.items,
    onThisDay: data.onThisDay?.items,
  }[id]?.length
  return 2 + (n || 2)
}

/** The header's one line: the date, the session and the market line (each part only when it is known). */
export function headerLine(data, now = new Date()) {
  const s = data?.session || {}
  const parts = []
  if (data?.day) parts.push(fmtDay(data.day))
  if (s.phase) parts.push(PHASE_LABEL[s.phase] || s.phase)
  const m = data?.market
  if (m?.regimeWord) parts.push(`${m.regimeWord} regime`)
  if (isNum(m?.pctAbove50)) parts.push(`${m.pctAbove50}% of stocks above the 50-day`)
  const toOpen = s.phase === 'premarket' ? fmtToOpen(s.minutesToOpen) : null
  if (toOpen) parts.push(toOpen)
  if (!parts.length) parts.push(fmtDay(new Date(now).toISOString().slice(0, 10)))
  return parts.join(' · ')
}

async function fetchToday(url) {
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) {
    const err = new Error(`Today could not be read (${res.status})`)
    err.status = res.status
    throw err
  }
  return res.json()
}

// ── cards ────────────────────────────────────────────────────────────────────────────────────

function Card({ id, title, note, end, children, testId }) {
  const uid = useId()
  return (
    <section className={s.card} aria-labelledby={`${uid}-t`} data-today-card={id} data-testid={testId}>
      <div className={s.sectionHead}>
        <h3 id={`${uid}-t`} className={s.sectionTitle}>{title}</h3>
        {note != null && <span className={s.sectionNote}>{note}</span>}
        {end && <span className={s.sectionEnd}>{end}</span>}
      </div>
      {children}
    </section>
  )
}

/** A section the server did not send. `plan` (fix round 1, I6): a figure the member's plan does not include -- the
 *  card's own neutral empty line, never an upsell. Anything else could not be read: said, with a retry (M7). */
function Unavailable({ reason, empty, onRetry }) {
  if (reason === 'plan') return <p className={s.empty}>{empty}</p>
  return (
    <p className={s.empty}>
      This could not be read just now.{' '}
      {onRetry && <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>Try again</button>}
    </p>
  )
}

/** The Restore button's on-demand library (lib/noteBatch.js, no default export). A property, so a rail can make the first
 *  fetch fail (follow-up B, item 6b; NotebookTab.jsx `noteBatchLoader` is the same shape). */
export const restoreBatchLoader = { load: () => import('../../lib/noteBatch') }
/** The Recap card's on-demand library (lib/reviewDrafts.js, named exports only), swappable the same way. */
export const recapDraftsLoader = { load: () => import('../../lib/reviewDrafts') }
/** Follow-up B fix round 1: an action whose code could not be fetched (twice) says so in plain words, with a Reload the
 *  member presses; the browser's own error text ("Failed to fetch dynamically imported module: <url>") never shows. */
export const ACTION_LOAD_FAILED = `${ACTION_UNAVAILABLE} ${RELOAD_TO_RECOVER}`
function ActionError({ error }) {
  if (!error) return null
  const lost = error === ACTION_LOAD_FAILED
  return (
    <p className={styles.error} role="alert">
      {error}
      {lost && <> <button type="button" className="btn btn-secondary btn-sm" onClick={pageReload.run}>Reload</button></>}
    </p>
  )
}

/** I3: today's note is in the Trash. The read never replaces it; the member chooses (the header's pair, B4). */
function TrashedNoteActions({ note, templateId, onChanged }) {
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState('')
  const run = async (which, fn) => {
    if (busy) return
    setBusy(which)
    setError('')
    try {
      await fn()
      invalidateNoteViews({ tags: true })
      onChanged?.()
    } catch (e) {
      // Only a server's own answer is shown as it is (`memberMessage`, set below); a chunk that could not be fetched
      // says so; anything else (a status-only failure, a request that never arrived) is the plain sentence.
      setError(isChunkLoadError(e) ? ACTION_LOAD_FAILED : e?.memberMessage || 'That did not go through. Nothing was changed.')
    } finally {
      setBusy(null)
    }
  }
  const restore = () => run('restore', async () => {
    // The batch door: it lands the restored revision (settleNoteWrites) before anything refreshes.
    // Follow-up A fix round 1 (I1): noteBatch has no default export; the retry is accepted by its own door.
    const { runNoteBatch } = await importWithOneRetry(() => restoreBatchLoader.load(), undefined,
      (m) => typeof m?.runNoteBatch === 'function')
    const out = await runNoteBatch({ ids: [note.id], op: 'restore' }).catch((err) => {
      // The batch door words a refused request from the server's answer (lib/noteBatch.js, `status` set).
      if (typeof err?.status === 'number' && err.message) err.memberMessage = err.message
      throw err
    })
    if (!out?.results?.some((r) => r.status === 'changed' || r.status === 'unchanged')) throw new Error('')
  })
  const fresh = () => run('fresh', () => openDailyNote({ templateId: templateId || undefined, seedToday: true, door: 'brief_start' }))
  return (
    <div className={styles.trashed} data-today-trashed="">
      <p className={s.empty}>{TRASHED_NOTE}</p>
      <button type="button" className="btn btn-secondary btn-sm" disabled={Boolean(busy)} onClick={restore}>{RESTORE_ACTION}</button>
      <button type="button" className="btn btn-primary btn-sm" disabled={Boolean(busy)} onClick={fresh}>{FRESH_ACTION}</button>
      <ActionError error={error} />
    </div>
  )
}

/** B4: the header's one button for today's note. `state` is todayNoteState's answer. */
function TodayNoteAction({ state, note, templateId, onOpenNote, onStart, onOpen, onChanged }) {
  const [opening, setOpening] = useState(false)
  if (state === 'loading') {
    // Holds the button's room until the read answers, so nothing in the header wraps or moves when it lands.
    return <span className={`btn btn-primary btn-sm ${styles.actionHold}`} aria-hidden="true">{NOTE_ACTION}</span>
  }
  if (state === 'trashed') return <TrashedNoteActions note={note} templateId={templateId} onChanged={onChanged} />
  const press = async () => {
    if (state === 'exists') { onOpenNote?.({ id: note.id, title: note.title }); return }
    if (opening) return
    setOpening(true)
    try { await (state === 'missing' ? onStart : onOpen)?.() } finally { setOpening(false) }
  }
  return (
    <button type="button" className="btn btn-primary btn-sm" disabled={opening} aria-busy={opening || undefined} onClick={press}>
      {opening ? OPENING_ACTION : NOTE_ACTION}
    </button>
  )
}

/** What the read said about today's note: `loading` (no answer yet), `unknown` (the read or its section failed),
 *  `trashed`, `missing` (none today: B1 never makes one) or `exists`. */
export function todayNoteState(data, error) {
  if (!data) return error ? 'unknown' : 'loading'
  const n = data.todayNote
  if (!n) return 'unknown'
  if (n.trashed) return 'trashed'
  if (n.missing || !n.id) return 'missing'
  return 'exists'
}

/** B2: the plan card is drawn for an existing note with open lines only. A line opens the note it is in. */
function PlanCard({ note, reason, onOpenNote, onRetry }) {
  if (!note) return <Card id="plan" title="Today's plan"><Unavailable reason={reason} onRetry={onRetry} /></Card>
  return (
    <Card id="plan" title="Today's plan" testId="today-plan">
      <ul className={s.rows} aria-label="Today's plan">
        {note.items.map((it) => (
          <li key={it.index}>
            <button type="button" className={s.row} title="Open today’s note"
              onClick={() => onOpenNote?.({ id: note.id, title: note.title })}>
              <span className={styles.box} aria-hidden="true">{it.checked && <UIcon name="check" size={16} gold={false} />}</span>
              <span className={it.checked ? styles.doneText : styles.taskText}>{it.text}</span>
              <span className="sr-only">{it.checked ? ' (done)' : ' (open)'}</span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/** Where a plan stands against its entry, in words: the state, or how far the price is from it. */
function setupState(r) {
  if (r.state === 'invalidated') return ['Below the stop', styles.dn]
  if (r.state === 'triggered') return ['Triggered', styles.up]
  if (r.state === 'no_price') return ['No price yet', '']
  return [isNum(r.distancePct) ? `${Math.abs(r.distancePct).toFixed(1)}% away` : '', s.value]
}

const setupNumbers = (r) => (r.state === 'invalidated' || r.state === 'no_price' ? ''
  : joined(isNum(r.distanceR) && `${r.distanceR}R`, isNum(r.entry) && `entry ${r.entry}`))

function SetupsCard({ setups, reason, onOpenNote, onRetry }) {
  if (!setups) {
    return (
      <Card id="setups" title="Setups near entry">
        <Unavailable reason={reason} empty="No setups to show." onRetry={onRetry} />
      </Card>
    )
  }
  const rows = setups.rows || []
  return (
    <Card id="setups" title="Setups near entry" testId="today-setups" end={setups.count > 0 && (
      <Link className={s.go} to={SETUPS_BOARD_PATH} state={{ from: FROM_DAILY_BRIEF }}>
        {setups.more > 0 ? `${setups.more} more in Setups` : 'Open Setups'}
      </Link>
    )}>
      {rows.length === 0 ? <FirstPlanAsk /> : (
        <ul className={s.rows}>
          {rows.map((r) => {
            const what = r.setupTag || r.noteTitle || 'Plan'
            const [state, tint] = setupState(r)
            const numbers = setupNumbers(r)
            return (
              <li key={`${r.noteId}:${r.symbol}`}>
                <button type="button" className={s.row} onClick={() => onOpenNote?.({ id: r.noteId })}
                  aria-label={[r.symbol, what, state, numbers].filter(Boolean).join(', ')}>
                  <span className={styles.tk}>{r.symbol}</span>
                  <span className={s.rowText}>{what}</span>
                  <span className={s.rowEnd}><span className={tint}>{state}</span>{numbers && <span className={styles.num}>{numbers}</span>}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

function nameLabel(r) {
  const e = r.earnings
  if (e) {
    const when = e.daysAway === 0 ? 'today' : e.daysAway === 1 ? 'tomorrow' : fmtShortDay(e.date).replace(/, \d{4}$/, '')
    return `Earnings ${when}${e.timing ? ` ${e.timing.toUpperCase()}` : ''}`
  }
  if (r.buzzHigh) return 'Room buzz high'
  return null
}

function nameEnd(r, day) {
  if (r.earnings && isNum(r.earnings.expectedMovePct)) return `exp. move ±${r.earnings.expectedMovePct}%`
  if (r.buzzHigh && isNum(r.mentions)) return `${r.mentions} mentions`
  if (isNum(r.price)) return `${r.source === 'close' && r.asOf < day ? 'closed at' : 'at'} ${r.price}`
  return ''
}

function NamesCard({ names, day, reason, onChanged }) {
  const [adding, setAdding] = useState(false)
  // M7: a names read that failed is said with a retry -- never the "add tickers" ask to a member who has names.
  if (!names) return <Card id="names" title="Your names"><Unavailable reason={reason} onRetry={onChanged} /></Card>
  const rows = names.rows || []
  const empty = names.count === 0
  return (
    <Card id="names" title="Your names" testId="today-names"
      end={empty ? null : (
        <button type="button" className="btn btn-ghost btn-sm" aria-expanded={adding} onClick={() => setAdding((v) => !v)}>
          {adding ? 'Done' : 'Add'}
        </button>
      )}>
      {empty ? (
        // B3: compact on the brief -- the one line and the field (no suggestions, no import row).
        <EmptyNamesAsk testId="today-names-ask" sentence={NAMES_ASK_LINE} suggestions={[]} canImport={false}
          onAdded={() => onChanged?.()} />
      ) : adding ? (
        <EmptyNamesAsk testId="today-names-ask" onAdded={() => onChanged?.()} />
      ) : null}
      {!empty && (
        <ul className={s.rows} aria-label="Your names">
          {rows.map((r) => {
            const end = nameEnd(r, day)
            return (
              <li key={r.symbol} className={`${s.row} ${styles.nameRow}`} data-static="">
                <span className={styles.tk}>{r.symbol}</span>
                <span className={s.rowText}>{nameLabel(r) || ''}</span>
                <span className={s.rowEnd}>
                  {isNum(r.changePct) && <span className={tone(r.changePct)}>{fmtPct(r.changePct)}</span>}
                  {end && <span className={styles.num}>{end}</span>}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {!empty && names.more > 0 && <p className={s.sectionNote}>{names.more} more on your lists.</p>}
    </Card>
  )
}

function YesterdayCard({ open, reason, onOpenNote, onRetry }) {
  if (!open) return <Card id="yesterday" title="Open from yesterday"><Unavailable reason={reason} onRetry={onRetry} /></Card>
  const items = open.items || []
  return (
    <Card id="yesterday" title="Open from yesterday" testId="today-yesterday">
      <ul className={s.rows}>
        {items.map((it) => (
          <li key={`${it.noteId}:${it.index}`}>
            <button type="button" className={s.row} onClick={() => onOpenNote?.({ id: it.noteId })}
              title={`In ${it.noteTitle || 'a note'}`}>
              <span className={styles.box} aria-hidden="true" />
              <span className={styles.taskText}>{it.text}</span>
              {it.from !== 'yesterday' && (
                <span className={`${s.rowEnd} ${it.from === 'overdue' ? styles.late : ''}`}>
                  {it.from === 'overdue' ? `Due ${fmtShortDay(it.due).replace(/, \d{4}$/, '')}` : 'Due today'}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {open.more > 0 && <p className={s.sectionNote}>{open.more} more in your tasks.</p>}
    </Card>
  )
}

function OnThisDayCard({ onThisDay, reason, onOpenNote, onRetry }) {
  if (!onThisDay) return <Card id="onThisDay" title="On this day"><Unavailable reason={reason} onRetry={onRetry} /></Card>
  const items = onThisDay.items || []
  const first = items[0]
  return (
    <Card id="onThisDay" title="On this day" testId="today-on-this-day"
      note={first ? (first.yearsAgo === 1 ? '1 year ago' : `${first.yearsAgo} years ago`) : null}>
      <ul className={s.rows}>
        {items.map((n) => (
          <li key={n.noteId}>
            <button type="button" className={`${s.row} ${styles.memory}`} onClick={() => onOpenNote?.({ id: n.noteId })}>
              {n.snippet && <span>“{n.snippet}”</span>}
              <span className={s.sectionNote}>From {n.title || 'Untitled'}, {fmtShortDay(n.day)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/** S18: after 16:05 ET, the existing review drafts written into today's note. Since simplify pass 2 (B1) the page
 *  never makes that note, so when there is none yet this press makes it, in the daily folder (made too if the member
 *  has none), and says where it went (DAILY_FOLDER_NOTICE). */
function RecapCard({ note, templateId, onOpenNote, onNotice, onWritten }) {
  // M8: the selected account is read from this tab's own choice; the accounts list is not fetched for it.
  const { accountId } = useJ2SelectedAccount(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const written = note?.recapWritten === true
  const write = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      // Follow-up B fix round 1: reviewDrafts has named exports only, so the retry is accepted by its own door.
      const m = await importWithOneRetry(() => recapDraftsLoader.load(), undefined,
        (mod) => typeof mod?.draftDailyReview === 'function')
      // Final fix I1: the press can make today's note, so it makes it as Start would: the member's daily template and
      // today's plan lines.
      const { note: landed, created } = await m.draftDailyReview({
        accountId, day: m.todayDayIso(), templateId, seedToday: true,
      })
      if (created) onNotice?.(DAILY_FOLDER_NOTICE)
      invalidateNoteViews({ tags: true })
      onWritten?.()
      onOpenNote?.(landed, null, { to: 'collapsed' })
    } catch (e) {
      setError(isChunkLoadError(e) ? ACTION_LOAD_FAILED : e?.memberMessage || "Couldn't write today's recap. Nothing was changed. Try again.")
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card id="recap" title="Today's recap" testId="today-recap">
      {written ? (
        // Final fix M3: the sentence only; the header's "Today's note" is the one door to the note.
        <p className={s.empty}>{RECAP_WRITTEN}</p>
      ) : (
        <>
          <p className={s.empty}>Your numbers, discipline and best and worst trade, drafted into today’s note.</p>
          <div className={styles.cardFoot}>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-busy={busy || undefined} onClick={write}>
              {busy ? 'Writing…' : RECAP_ACTION}
            </button>
          </div>
        </>
      )}
      <ActionError error={error} />
    </Card>
  )
}

function SkeletonCard({ id }) {
  return (
    <section className={`${s.card} ${styles.skeleton}`} aria-hidden="true" data-today-skeleton={id}>
      <span className={styles.skelTitle} />
      <span className={styles.skelLine} />
      <span className={styles.skelLine} />
    </section>
  )
}

/** Research home's "Reporting soon" and "Passed setups", below the cards, folded by default (the member's own
 *  open/closed choice is kept per box, CollapsibleSection). A walkthrough running now unfolds both, so its anchors are
 *  on screen; the palette's "Earnings prep" (`#prep`) unfolds Reporting soon. */
function MoreBoxes({ onOpenNote }) {
  const prepOn = earningsPrepEnabled()
  const passedOn = passedSetupsEnabled()
  const tourWanted = useSyncExternalStore(subscribeRegistryTourWanted, getRegistryTourWanted, () => null)
  const location = useLocation()
  if (!prepOn && !passedOn) return null
  const tourSignal = tourWanted ? `tour:${tourWanted}` : null
  const prepSignal = location.hash === NOTEBOOK_PREP_HASH ? `prep:${location.key}` : null
  return (
    <div className={styles.more} data-today-more="">
      {prepOn && (
        <CollapsibleSection id="nb-today-reporting-soon" title="Reporting soon" openSignal={tourSignal || prepSignal}>
          <Suspense fallback={null}><ReportingSoon onOpenNote={onOpenNote} /></Suspense>
        </CollapsibleSection>
      )}
      {passedOn && (
        <CollapsibleSection id="nb-today-passed-setups" title="Passed setups" openSignal={tourSignal}>
          <Suspense fallback={null}><PassedSetups /></Suspense>
        </CollapsibleSection>
      )}
    </div>
  )
}

// ── the page ─────────────────────────────────────────────────────────────────────────────────

/** Milliseconds to the next ET wall-clock time `hh:mm` (today's, else tomorrow's). */
export function msUntilET(hh, mm, now = new Date()) {
  const { hour, minute } = etParts(now)
  const nowMin = hour * 60 + minute
  let diff = hh * 60 + mm - nowMin
  if (diff <= 0) diff += 24 * 60
  return diff * 60_000 - now.getSeconds() * 1000 - now.getMilliseconds() + 1000
}

/** The ET calendar day of `now`, as YYYY-MM-DD. */
function etDay(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}`
}

/** How old an answer may be before a return to the tab reads again (fix round 2, N4). */
export const REVISIT_STALE_MS = 90_000

/** M1: Today re-reads when the tab comes back into view, and at the session boundaries that change what it shows --
 *  the recap's start (16:05 ET, the server's own `recapFrom` on a half-day) and ET midnight (a new day's note).
 *  N4: a return to the tab re-reads only when the answer is REVISIT_STALE_MS old, or the ET day or the session phase
 *  has changed since it was read -- flicking between the chart and the Notebook costs nothing. */
function useTodayRefresh(mutate, data) {
  const readAt = useRef(0)
  const answer = useRef(null)
  useEffect(() => {
    if (!data) return
    readAt.current = Date.now()
    answer.current = { day: data.day, phase: data.session?.phase }
  }, [data])
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState !== 'visible' || !answer.current) return
      const now = new Date(Date.now())
      const moved = etDay(now) !== answer.current.day || clientSession(now).phase !== answer.current.phase
      if (moved || Date.now() - readAt.current >= REVISIT_STALE_MS) mutate()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [mutate])
  const recapFrom = data?.session?.recapFrom
  useEffect(() => {
    const [h, m] = String(recapFrom || '16:05').split(':').map(Number)
    const timers = [setTimeout(() => mutate(), msUntilET(h, m)), setTimeout(() => mutate(), msUntilET(0, 0))]
    return () => timers.forEach(clearTimeout)
  }, [mutate, recapFrom])
}

/** B2: what a card draws for this answer -- `content`, `ask` (the compact first-run ask: no setups, or no names) or
 *  `retry` (its section could not be read: said, with a retry, M7) -- or null: nothing to show, so it is not drawn. A
 *  figure the member's plan does not include (`reasons[key] === 'plan'`) is nothing to show. */
export function cardKind(id, data) {
  const reasons = data?.reasons || {}
  const unread = (key) => (reasons[key] === 'plan' ? null : 'retry')
  const listed = (section, key) => (!section ? unread(key) : (section.items || []).length ? 'content' : null)
  switch (id) {
    case 'recap': return 'content'
    case 'plan': {
      const n = data?.todayNote
      if (!n) return unread('todayNote')
      return !n.trashed && !n.missing && n.id && n.openCount > 0 && (n.items || []).length ? 'content' : null
    }
    case 'setups':
      if (!data?.setups) return unread('setups')
      return (data.setups.rows || []).length ? 'content' : 'ask'
    case 'names':
      if (!data?.names) return unread('names')
      return data.names.count === 0 ? 'ask' : 'content'
    case 'yesterday': return listed(data?.openFromYesterday, 'openFromYesterday')
    case 'onThisDay': return listed(data?.onThisDay, 'onThisDay')
    default: return null
  }
}

/** I7: the inline first-run ask after a Skip sits BELOW the cards, in a slot that holds its height from the first
 *  paint when the preferences already say it is due, so it never pushes a card. */
function FirstRunSlot({ onOpenNote, onOpenToday }) {
  const on = starterPacksEnabled()
  const { prefs, loading, readFailed } = usePreferences(on)
  const due = firstRunInlineIsDue({ enabled: on, prefsReady: !loading && !readFailed, tipsRaw: prefs?.[TIPS_PREF] })
  return (
    <div className={due ? styles.firstRunSlot : undefined} data-today-first-run={due ? 'due' : ''}>
      <FirstRunInlineSlot onOpenNote={onOpenNote} onOpenToday={onOpenToday} />
    </div>
  )
}

export default function TodayHome({
  onOpenNote, onOpenToday, onStartToday, onNotice, dailyTemplateId = '', headingRef,
}) {
  // B1 (simplify pass 2): ONE read, `make=0`, in every state -- opening the brief never makes today's note or its
  // folder. It used to make the note (`make` / `hold` / `wait`, decided by NotebookTab from the first run's state).
  const { data, error, mutate } = useSWR(TODAY_READ_URL, fetchToday,
    { revalidateOnFocus: false, shouldRetryOnError: false })
  const recapOn = reviewDraftsEnabled()
  const order = data ? cardOrder(data.session, { recapOn }) : SKELETON_ORDER
  const reasons = data?.reasons || {}
  useTodayRefresh(mutate, data)
  // Review 4e: a registry walkthrough running now (the signal MoreBoxes unfolds the boxes on).
  const tourWanted = useSyncExternalStore(subscribeRegistryTourWanted, getRegistryTourWanted, () => null)
  // Final fix (C5): the gate publishes the wanted tour from an EFFECT, after the render in which this home first draws
  // (with its chunk in hand), so the latches below could set before the tour was wanted and Notices drew under a
  // starting tour. A walkthrough asked for on THIS visit (Help's navigation state, or a request still pending) holds
  // the latches from the first render until that tour has ended (the gate's closed count moves on, which it also does
  // for a request it drops).
  const location = useLocation()
  const closedCount = useSyncExternalStore(subscribeRegistryTourClosed, getRegistryTourClosedCount, () => 0)
  const [askedAt] = useState(() => (
    location.state?.startRegistryTourId || hasPendingRegistryTourOpen() ? getRegistryTourClosedCount() : null))
  const tourAsked = Boolean(tourWanted) || (askedAt !== null && closedCount === askedAt)
  // Fix round 2 (re-review): the hold covers only what has not been drawn yet. Once Notices or the note sections are on
  // screen they stay, so a walkthrough that starts later never unmounts them and shifts the boxes up mid-tour.
  const [noticesDrawn, setNoticesDrawn] = useState(false)
  const [notesDrawn, setNotesDrawn] = useState(false)
  const showNotices = noticesDrawn || !tourAsked
  const showNotes = notesDrawn || (Boolean(data || error) && !tourAsked)
  if (showNotices && !noticesDrawn) setNoticesDrawn(true)
  if (showNotes && !notesDrawn) setNotesDrawn(true)

  // S20 "Morning open rate": the Today home opened, once per mount. `created` stays in the event and is false on every
  // open now (B1: the read never makes the note); a Start press is the list button's own door.
  const trackedRef = useRef(false)
  useEffect(() => {
    if (!data || trackedRef.current) return
    trackedRef.current = true
    trackNotebookEvent(NOTEBOOK_EVENTS.TODAY_OPENED, {
      session: data.session?.phase, created: data.todayNote?.created === true,
    })
  }, [data])

  const refresh = () => mutate()
  const noteState = todayNoteState(data, error)
  // B2: only what has something to show is drawn, in the session's order. B5: nothing but the asks -> one quiet line.
  const drawn = data ? order.filter((id) => cardKind(id, data)) : order
  const nothingYet = Boolean(data) && !drawn.some((id) => cardKind(id, data) !== 'ask')
  // Which cards stand in the first column is decided once per set of cards, so none of them changes sides when one
  // grows (a name added, the "Add" form opened).
  const drawnKey = data ? drawn.join() : ''
  const [split, setSplit] = useState({ key: '', at: 1 })
  if (data && split.key !== drawnKey) setSplit({ key: drawnKey, at: splitAt(drawn.map((id) => cardRows(id, data))) })
  const sides = [drawn.slice(0, split.at), drawn.slice(split.at)]
  // Where two columns stand side by side, each ends with one of the two note sections, so neither column has a hole.
  // Anywhere else they follow the cards, and what lands late moves none of them.
  const isDesktop = useIsDesktop()
  const beside = isDesktop && Boolean(data) && !error && sides.every((ids) => ids.length > 0)
  const homeNotes = (part) => showNotes && (
    <Suspense fallback={null}>
      <HomeNotes ready part={part} onOpenNote={onOpenNote} styles={s} className={styles.columns} rowClassName={styles.memory} />
    </Suspense>
  )

  const card = (id) => {
    if (!data) return <SkeletonCard key={id} id={id} />
    switch (id) {
      case 'plan': return (
        <PlanCard key={id} note={data.todayNote} reason={reasons.todayNote} onOpenNote={onOpenNote} onRetry={refresh} />
      )
      case 'recap': return (
        <RecapCard key={id} note={data.todayNote} templateId={dailyTemplateId} onOpenNote={onOpenNote} onNotice={onNotice}
          onWritten={refresh} />
      )
      case 'setups': return (
        <SetupsCard key={id} setups={data.setups} reason={reasons.setups} onOpenNote={onOpenNote} onRetry={refresh} />
      )
      case 'names': return <NamesCard key={id} names={data.names} day={data.day} reason={reasons.names} onChanged={refresh} />
      case 'yesterday': return (
        <YesterdayCard key={id} open={data.openFromYesterday} reason={reasons.openFromYesterday} onOpenNote={onOpenNote}
          onRetry={refresh} />
      )
      case 'onThisDay': return (
        <OnThisDayCard key={id} onThisDay={data.onThisDay} reason={reasons.onThisDay} onOpenNote={onOpenNote}
          onRetry={refresh} />
      )
      default: return null
    }
  }

  return (
    <div className={s.page} data-today-home="" aria-busy={!data && !error ? true : undefined}>
      <header className={`${s.head} ${styles.head}`}>
        {/* M4: the page's h1 is the Journal's ("Trade Journal"); this section's heading is the panel row's own name,
            "Daily brief" (simplify pass 2, A1). */}
        {/* Simplify pass 2: the page's ONE "Daily brief" heading, and the pane's focus landing (NotebookTab hands down
            `paneHeadingRef` and draws no hidden heading of its own here). Programmatic focus only (tabIndex -1); the
            app's own :focus-visible ring shows it to a keyboard member. */}
        <h2 ref={headingRef} tabIndex={-1} className={s.title} data-focus-fallback="">Daily brief</h2>
        <div className={s.end} data-today-actions="">
          <TodayNoteAction state={noteState} note={data?.todayNote} templateId={dailyTemplateId} onOpenNote={onOpenNote}
            onStart={onStartToday} onOpen={onOpenToday} onChanged={refresh} />
        </div>
        <p className={styles.line} data-today-line="">{headerLine(data)}</p>
      </header>
      {error && <LoadFailed compact what="your Daily brief" error={error} onRetry={refresh} />}
      {/* Go-live wave 1: Research home's Notices, at the top of the cards (nothing at all when there is nothing).
          Fix round 1 (review 4e): held while a walkthrough is wanted, with the note sections below: both land late and
          would push the folded boxes a tour has just scrolled into view. They come in when the tour ends. Fix round 2:
          only what has not been drawn yet is held; once drawn, they stay. */}
      {showNotices && <Suspense fallback={null}><NoticesPanel /></Suspense>}
      {nothingYet && <p className={styles.nothing} data-today-nothing="">{NOTHING_YET}</p>}
      {!error && (
        <div className={styles.columns}>
          {sides.map((ids, i) => ids.length > 0 && (
            <div key={ids[0]}>{ids.map(card)}{beside && homeNotes(i ? 'positions' : 'review')}</div>
          ))}
        </div>
      )}
      {(data || error) && <FirstRunSlot onOpenNote={onOpenNote} onOpenToday={refresh} />}
      {!beside && homeNotes()}
      {(data || error) && <MoreBoxes onOpenNote={onOpenNote} />}
    </div>
  )
}
