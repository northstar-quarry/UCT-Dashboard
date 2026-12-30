// The routine block (Notebook widgets phase 2, wave 9, Task 9.13): a routine's items for the bound day as
// checkboxes, the day's progress, a skip toggle, and the consistency, run and best-run lines.
//
// params { routineId, day: ''|'YYYY-MM-DD', bind: 'note-day'|'next-trading-day'|'week'|'today', display }.
// The day it shows: `bind === 'today'` reads the day 'today' (the SERVER resolves it: the session on or after
// today ET) and follows it across ET midnight; else `params.day`; else, from the note's day
// (`editor.storage.uctJournalWidgets.noteDay`, else today ET), ruling W9-R33: `next-trading-day` is the session
// after it, `week` that week's last trading day (spec §6.2), and `note-day` the day itself.
//
// ⛔⛔ LIVE STATE IS NEVER NOTE STATE. A tick, a skip, a restore and an adopted entry go through lib/blocks/toolsApi
// (the routine tables, never a note); this file makes no request of its own. The body calls `setParams` ONLY from
// the card's "…" ("Follow today" on or off, and which view comes first), each ONE call carrying its search text:
// never on mount, a read, a tick, a skip or an adoption.
// ⛔ Every sentence a member reads is TOOL_COPY's, the server's own line (consistency, run, best run, a refusal), or
//    a word below (ruling W9-R26). No surface shows a 0: the server sends no line for one, and the partial is shown
//    only once an item is ticked. A not-done day is a text label with a tooltip: never red, never struck out.
// ⛔ ONE live region, mounted for the block's whole life: a sentence set by a control (or by the menu, which closes
//    as it acts) is still on screen after that control is gone, and the offline sentence is said there once.
// ⛔ A busy or offline control is `aria-disabled` with a guard in its handler, never `disabled`, so focus stays on it.
//
// The card's title row is the routine's name with the day and how it stands (blockHead.js); everything besides ticking
// is in the card's one "…" (lib/cardMenu.js). A reader (a locked note, a version preview) has the one row that writes
// nothing.
// Task 9.15: "P&L on days you finished it" flips the items (and their lines) to the shared VsPnlPanel. The flip is
// COMPONENT STATE, never the note: `display: 'pnl'` ("Show the P&L comparison first", offered once the comparison is
// on screen, ONE setParams call) only decides which view the block opens on. The panel is mounted at the first
// flip and kept, hidden, after it, so flipping back and forth reads the comparison once.
// An item whose id is in the day's `suggested` (the server's read-time hint, Task 9.7) shows "From your trades: looks
// done" beside it while it is unticked. ⛔ The hint never ticks the item: nothing counts as done without a tick.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import UIcon from '../../../../../components/ui/UIcon'
import { todayET } from '../../../lib/calendar'
import useCardMenu from '../../../lib/cardMenu'
import { TOOL_COPY, isOffline, readDay, resolvedTodayIfCurrent, setSkipped, subscribe, tick, unarchive } from '../../../lib/blocks/toolsApi'
import { editorNoteDay, forDayLabel, readKeyOf, sessionAfter, toolSearchText, weekLastSession } from '../../../lib/blocks/toolDays'
import useBlockHead, { cardMenuButton } from './blockHead'
import { BlockLoading, NOT_SAVED } from './blockStates'
import VsPnlPanel, { PNL_FIRST, ROUTINE_FLIP } from './VsPnlPanel'
import styles from './Blocks.module.css'
import own from './RoutineBlock.module.css'

/** The day states' member words (ruling W9-R26). `open` is a scheduled day today or later, not yet done. */
export const STATE_WORDS = Object.freeze({ done: 'Done', not_done: 'Not done', skipped: 'Skipped', off: 'Off day', open: 'Not yet' })
export const NOT_DONE_TIP = 'Not enough items were ticked to count this day as done.'
export const NEGATIVE_TICKED = "Didn't happen"
export const SKIP = 'Skip this day'
/** The read-time hint beside an item the day's trades satisfy (Task 9.7). Server owner: routine_insights.SUGGEST_LINE;
 *  bound to it through the shared vectors' `routine_vs_pnl` section (VsPnlPanel.contract.test.js, ruling W9-R46). */
export const SUGGESTED = 'From your trades: looks done'
export const FOLLOW = 'Follow today'
/** Ruling W9-R34: a FUTURE day that cannot be ticked yet. */
export const futureLine = (day) => `You can tick this on ${forDayLabel(day).replace(/^For /, '')}.`

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const isDay = (d) => typeof d === 'string' && DAY_RE.test(d)
// The day helpers are lib/blocks/toolDays' (the tracker block reads its day by the same rule); re-exported here.
export { sessionAfter, weekLastSession }

/** A read's failure code -> the block's state. */
const READ_STATE = { offline: 'offline', unavailable: 'unavailable', missing: 'missing' }
/** Write refusals whose sentence is the server's own, with nothing to retry. */
const SERVER_SENTENCE = new Set(['read_only', 'count_cap', 'conflict'])

function ItemControl({ item, on, hint, inert, onToggle }) {
  const noteId = useId()
  const hintId = useId()
  const negativeTicked = item.negative && on
  const describedBy = negativeTicked ? noteId : hint ? hintId : undefined
  return (
    <li>
      <button type="button" role="checkbox" aria-checked={on} aria-label={item.text} aria-disabled={inert || undefined}
        aria-describedby={describedBy} data-item-id={item.id}
        className={styles.tick}
        onClick={() => { if (!inert) onToggle(item, !on) }}>
        <span className={styles.square} aria-hidden="true"><UIcon name="check" size={16} gold={false} /></span>
        <span className={styles.words}>{item.text}</span>
        {negativeTicked && <span id={noteId} className={own.note}>{NEGATIVE_TICKED}</span>}
      </button>
      {hint && <span id={hintId} className={own.suggest} data-suggested="">{SUGGESTED}</span>}
    </li>
  )
}

function ItemText({ item, on, hint }) {
  return (
    <li>
      <span className={own.readItem}>
        <span className={`${styles.square} ${on ? styles.squareOn : ''}`} aria-hidden="true"><UIcon name="check" size={16} gold={false} /></span>
        <span className={styles.words}>{item.text}</span>
        {item.negative && on && <span className={own.note}>{NEGATIVE_TICKED}</span>}
        {on && !item.negative && <span className="sr-only">(ticked)</span>}
        {hint && <span className={own.suggest} data-suggested="">{SUGGESTED}</span>}
      </span>
    </li>
  )
}

function StateWord({ state }) {
  const word = STATE_WORDS[state]
  if (!word) return null
  return <span title={state === 'not_done' ? NOT_DONE_TIP : undefined}>{word}</span>
}

export default function RoutineBlock({ params, setParams, editable, editor }) {
  const p = params || {}
  const routineId = typeof p.routineId === 'string' ? p.routineId : ''
  const bind = typeof p.bind === 'string' ? p.bind : 'note-day'
  const follow = bind === 'today'
  const display = p.display === 'pnl' ? 'pnl' : 'items'
  const noteDay = editorNoteDay(editor)
  const readKey = readKeyOf(p, noteDay)
  const base = `${routineId}|${readKey}`
  // The flip (Task 9.15): the member's own view, held against the display it was made from. A display the note changes
  // to (the card's "…", an undo, another tab's save) starts it over, so that display is what the block shows next.
  const [flip, setFlip] = useState({ display, on: display === 'pnl' })
  if (flip.display !== display) setFlip({ display, on: display === 'pnl' })
  const showPnl = flip.display === display ? flip.on : display === 'pnl'
  const panelMounted = useRef(false)
  // M-1: the comparison reads FINISHED days only (W9-R13), so a tick or Skip this block applied that changed a past
  // day's state re-reads it (the tracker's pnlTick, in routine terms); a change to today or later never does.
  const [pnlTick, setPnlTick] = useState(0)

  const [attempt, setAttempt] = useState(0)
  // { base, attempt, status: 'ready'|'offline'|'unavailable'|'missing'|'failed', entry?, tool?, day? }. A read for
  // another (routine, day, attempt) is read as loading, so a settings change never shows the old day's ticks.
  const [read, setRead] = useState(null)
  const [overrides, setOverrides] = useState({})        // itemId -> { on, seq }: a tick on its way
  const [skipBusy, setSkipBusy] = useState(false)
  const [offline, setOffline] = useState(isOffline())
  const [feedback, setFeedback] = useState(null)         // { text, retry?, focus? }
  const wrap = useRef(null)
  const alive = useRef(true)
  const seq = useRef(0)
  const focusAfterRead = useRef(false)
  const toolSeen = useRef(null)            // the tool a restore's re-read handed this block (N-2)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const cur = read && read.base === base && read.attempt === attempt ? read : null
  const readRef = useRef(read)
  readRef.current = read

  // The read: one per (routine, day, attempt), batched by the layer with every other block's.
  useEffect(() => {
    if (!routineId) return undefined
    let live = true
    readDay('routine', routineId, readKey).then((r) => {
      if (!live) return
      if (r.ok) {
        setRead({ base, attempt, status: 'ready', entry: r.entry, tool: r.tool, day: r.resolvedDay })
      } else setRead({ base, attempt, status: READ_STATE[r.code] || 'failed' })
    })
    return () => { live = false }
  }, [routineId, readKey, base, attempt])

  // Adoption: a tick landed in this page (another block of the same routine and day) or in another tab, the tab came
  // back to the front, ET midnight passed, or the routine was restored (then the tool rides along). Never the note.
  // I-1: a follow-today block takes the entry's day (the server's new 'today'); any other block ignores another
  // day's entry, so a day line, its ticks and the next tick's day can never be two different days.
  useEffect(() => {
    if (!routineId) return undefined
    return subscribe('routine', routineId, readKey, (entry, tool) => {
      if (!alive.current || !entry || typeof entry !== 'object') return
      if (tool && typeof tool === 'object') toolSeen.current = tool
      setRead((r) => {
        if (!r || r.base !== base || r.status !== 'ready') return r
        const next = tool && typeof tool === 'object' ? { ...r, tool } : r
        if (follow) return isDay(entry.day) ? { ...next, entry, day: entry.day } : { ...next, entry }
        if (isDay(entry.day) && entry.day !== r.day) return r
        return { ...next, entry }
      })
    })
  }, [routineId, readKey, base, follow])

  // The browser's own connection events: controls follow them, and a read that found us offline is re-made.
  const statusRef = useRef(null)
  statusRef.current = cur?.status ?? null
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const off = () => setOffline(true)
    const on = () => {
      setOffline(false)
      if (statusRef.current === 'offline') setAttempt((n) => n + 1)
    }
    window.addEventListener('offline', off)
    window.addEventListener('online', on)
    return () => { window.removeEventListener('offline', off); window.removeEventListener('online', on) }
  }, [])

  // After a read Retry, once the read has landed: the block's first control, else the card's "…". A layout effect, so
  // the focus moves in the same commit that shows the control (N-3).
  useLayoutEffect(() => {
    if (!focusAfterRead.current || !cur) return
    focusAfterRead.current = false
    const root = wrap.current
    const el = (cur.status === 'ready'
      ? root?.querySelector('[role="checkbox"]')
      : root?.querySelector('[data-read-retry]')) || cardMenuButton(root)
    el?.focus?.()
  }, [cur])

  const adoptAnswer = useCallback((entry) => {
    const before = readRef.current
    if (before && before.base === base && before.status === 'ready' && !(isDay(entry?.day) && entry.day !== before.day)) {
      const day = isDay(entry?.day) ? entry.day : before.day
      if (isDay(day) && day < todayET() && entry?.state !== before.entry?.state) setPnlTick((n) => n + 1)
    }
    setRead((r) => {
      if (!r || r.base !== base || r.status !== 'ready') return r
      if (isDay(entry?.day) && entry.day !== r.day) return r
      return { ...r, entry }
    })
  }, [base])

  /** A refused or failed write: the sentence it earns, and a Retry (which returns focus to `focus`) where trying
   *  again can help. Offline is said by the live region itself. */
  const failed = useCallback((out, retry, focus) => {
    if (out.code === 'offline') { setOffline(true); setFeedback(null); return }
    if (out.code === 'window') { setFeedback({ text: TOOL_COPY.window }); return }
    if (out.code === 'missing') { setFeedback({ text: TOOL_COPY.missing }); return }
    if (SERVER_SENTENCE.has(out.code) && out.message && out.message !== TOOL_COPY.tickFailed) { setFeedback({ text: out.message }); return }
    setFeedback({ text: NOT_SAVED, retry, focus })
  }, [])

  // N-5: the day a write goes to is read when it is SENT (a Retry made after ET midnight writes to the new day), and a
  // block whose day moves drops what was pending for the old one (its sentence and its Retry): a follow-today block
  // at ET midnight, and (Task 9.14 fix round 1, I-3) ANY block whose read key changes, a bind switch among them, so a
  // Retry can never write the old day's tick to the new day. An answer that lands after the switch is dropped too.
  const writeDayRef = useRef(null)
  writeDayRef.current = cur?.day ?? null
  const baseRef = useRef(base)
  baseRef.current = base
  const shownDay = useRef(null)
  const shownBase = useRef(base)
  const curDay = cur?.day
  useEffect(() => {
    if (!curDay) return
    if (follow && shownDay.current && shownDay.current !== curDay) { setFeedback(null); setOverrides({}) }
    shownDay.current = curDay
  }, [curDay, follow])
  useEffect(() => {
    if (shownBase.current === base) return
    shownBase.current = base
    setFeedback(null)
    setOverrides({})
  }, [base])
  const sendTick = useCallback(async (item, on) => {
    const writeDay = writeDayRef.current
    if (!writeDay) return
    const mine = ++seq.current
    const sentFor = baseRef.current
    setFeedback(null)
    setOverrides((o) => ({ ...o, [item.id]: { on, seq: mine } }))
    const out = await tick(routineId, writeDay, item.id, on)
    if (!alive.current || baseRef.current !== sentFor) return
    // Only the newest tick of this item clears its override: an older answer never overwrites a newer press.
    setOverrides((o) => {
      if (o[item.id]?.seq !== mine) return o
      const next = { ...o }
      delete next[item.id]
      return next
    })
    if (out.ok) { adoptAnswer(out.entry); return }
    failed(out, () => sendTick(item, on), `[data-item-id="${item.id.replace(/["\\]/g, '\\$&')}"]`)
  }, [routineId, adoptAnswer, failed])

  const sendSkip = useCallback(async (skipped) => {
    const writeDay = writeDayRef.current
    if (!writeDay) return
    const sentFor = baseRef.current
    setFeedback(null)
    setSkipBusy(true)
    const out = await setSkipped(routineId, writeDay, skipped)
    if (!alive.current) return
    setSkipBusy(false)
    if (baseRef.current !== sentFor) return
    if (out.ok) { adoptAnswer(out.entry); return }
    failed(out, () => sendSkip(skipped), null)
  }, [routineId, adoptAnswer, failed])

  const retry = () => {
    const f = feedback
    if (!f?.retry) return
    const back = f.focus ? wrap.current?.querySelector(f.focus) : cardMenuButton(wrap.current)
    back?.focus?.()
    f.retry()
  }

  // -- what the card's "…" does -----------------------------------------------------------------------------
  const name = typeof cur?.tool?.name === 'string' ? cur.tool.name : ''
  const archived = cur?.tool?.archived === true
  const announce = useCallback((text) => { if (alive.current) setFeedback({ text }) }, [])

  const editRoutine = () => {
    import('../routines/openRoutineEditor')
      .then((m) => m.openRoutineEditor({ editor, routineId, announce }))
      .catch(() => announce(TOOL_COPY.flagOff))
  }
  const manage = () => {
    import('../myTools/openMyTools')
      .then((m) => m.openMyTools({ editor, tab: 'routines', defId: routineId }))
      .catch(() => announce(TOOL_COPY.flagOff))
  }
  // Each day setting is ONE setParams call, its search text riding the same transaction.
  const followToday = async () => {
    let day = null
    if (!isOffline()) {
      const r = await readDay('routine', routineId, 'today')
      if (r.ok && isDay(r.resolvedDay)) day = r.resolvedDay
    }
    day = day || resolvedTodayIfCurrent()
    if (!alive.current) return
    if (!day) {
      if (isOffline()) setOffline(true)
      else setFeedback({ text: NOT_SAVED, retry: followToday })
      return
    }
    setFeedback(null)
    setParams?.({ bind: 'today', day: '' }, { searchText: toolSearchText('routine', name, day, 'today') })
  }
  const useNoteDay = () => {
    setFeedback(null)
    setParams?.({ bind: 'note-day', day: noteDay }, { searchText: toolSearchText('routine', name, noteDay, 'note-day') })
  }
  const setDisplay = (next) => {
    setFeedback(null)
    setParams?.({ display: next }, { searchText: toolSearchText('routine', name, cur?.day || noteDay, bind) })
  }
  const restore = async () => {
    setFeedback(null)
    toolSeen.current = null
    const out = await unarchive('routine', routineId)
    if (!alive.current) return
    // The layer re-reads every placed block of this routine (this one too), handing each the tool. Only when that
    // re-read did not reach this block (a write that landed meanwhile makes the layer drop it) does it read afresh,
    // so a normal Restore shows no loading screen and sends no second read (N-2).
    if (out.ok) {
      if (toolSeen.current?.archived !== false) setAttempt((n) => n + 1)
      return
    }
    failed(out, restore, null)
  }

  const ready = cur?.status === 'ready'
  const now = cur?.entry || {}
  const canTick = ready && editable && !archived && now.writable !== false
  const act = useRef(null)
  useEffect(() => { act.current = { skip: () => sendSkip(now.skipped !== true), followToday, useNoteDay, setDisplay, editRoutine, manage, restore } })
  const skipOff = offline || skipBusy
  const skipped = now.skipped === true
  const noFollow = !follow && offline && !resolvedTodayIfCurrent()
  const mine = Boolean(editable && routineId)
  useCardMenu(useMemo(() => {
    const rows = []
    if (canTick) rows.push({ label: SKIP, tick: skipped, off: skipOff, run: () => act.current.skip() })
    // I-1: the flip is a VIEW (it writes nothing), so a reader has it too.
    if (ready) rows.push({ label: ROUTINE_FLIP, tick: showPnl, run: () => setFlip({ display, on: !showPnl }) })
    if (ready && mine && (showPnl || display === 'pnl')) {
      rows.push({ label: PNL_FIRST, tick: display === 'pnl', run: () => act.current.setDisplay(display === 'pnl' ? 'items' : 'pnl') })
    }
    if (ready && mine) rows.push({ label: FOLLOW, tick: follow, off: noFollow, run: () => (follow ? act.current.useNoteDay() : act.current.followToday()) })
    if (mine) {
      rows.push({ label: 'Edit routine', icon: 'edit', line: rows.length > 0, run: () => act.current.editRoutine() })
      rows.push({ label: 'Manage routines', icon: 'gear', run: () => act.current.manage() })
    }
    if (mine && archived) rows.push({ label: 'Restore this routine', icon: 'refresh', run: () => act.current.restore() })
    return rows
  }, [canTick, skipped, skipOff, ready, mine, showPnl, display, follow, noFollow, archived]))
  const dayText = ready ? forDayLabel(cur.day, bind) : ''
  const state = ready ? now.state : ''
  useBlockHead(name || null, useMemo(() => (dayText
    ? <span className={styles.facts}><span>{dayText}</span><StateWord state={state} /></span> : null), [dayText, state]))

  // -- the body -------------------------------------------------------------------------------------------------
  // Task 9.14 fix round 1 (M-7): a state's sentence (not available, offline, a read failure) is said BY the one live
  // region, never by a second status element of its own.
  let body = null
  let stateLine = null
  if (!routineId) {
    stateLine = { text: TOOL_COPY.missing }
  } else if (!cur) {
    body = <BlockLoading />
  } else if (cur.status === 'offline') {
    stateLine = { text: TOOL_COPY.offline }
  } else if (cur.status === 'unavailable') {
    stateLine = { text: TOOL_COPY.flagOff }
  } else if (cur.status === 'missing') {
    stateLine = { text: TOOL_COPY.missing }
  } else if (cur.status === 'failed') {
    stateLine = { text: TOOL_COPY.readFailedRoutine, readRetry: true }
  } else if (showPnl) {
    body = archived ? <p className={styles.muted}>{TOOL_COPY.archivedRoutine}</p> : null
  } else {
    const entry = cur.entry || {}
    const items = Array.isArray(entry.items) ? entry.items.filter((it) => it && typeof it.id === 'string' && it.text) : []
    const tickedOf = (id) => (Object.hasOwn(overrides, id) ? overrides[id].on : entry.ticked?.[id] === true)
    const done = items.filter((it) => tickedOf(it.id)).length
    // The server's own rule: "4 of 6" once something is ticked, never "0 of 6" and never "0 of 0".
    const partial = done > 0 && items.length > 0 ? `${done} of ${items.length}` : null
    const shut = entry.writable === false && !archived && entry.state !== 'off'
    const future = shut && cur.day > todayET()                 // W9-R34: not yet; the 7-day sentence is for the past
    const run = entry.run && typeof entry.run === 'object' ? entry.run : {}
    // The server's read-time hint, shown only while the item is unticked (a ticked item needs no hint).
    const suggested = new Set(Array.isArray(entry.suggested) ? entry.suggested.filter((x) => typeof x === 'string') : [])
    const hintOf = (id) => suggested.has(id) && !tickedOf(id)
    body = (
      <>
        {archived && <p className={styles.muted}>{TOOL_COPY.archivedRoutine}</p>}
        {shut && <p className={styles.muted}>{future ? futureLine(cur.day) : TOOL_COPY.window}</p>}
        {items.length > 0 && (
          <ul className={own.items} aria-label={name || 'Routine'}>
            {items.map((it) => (canTick
              ? <ItemControl key={it.id} item={it} on={tickedOf(it.id)} hint={hintOf(it.id)} inert={offline || Object.hasOwn(overrides, it.id)} onToggle={sendTick} />
              : <ItemText key={it.id} item={it} on={tickedOf(it.id)} hint={hintOf(it.id)} />))}
          </ul>
        )}
        <p className={styles.facts}>
          {partial && <span>{partial}</span>}
          {typeof entry.consistency === 'string' && entry.consistency && <span>{entry.consistency}</span>}
          {typeof run.line === 'string' && run.line && (
            <span className={run.milestone === true ? own.milestone : undefined} data-milestone={run.milestone === true ? '' : undefined}>
              {run.line}
            </span>
          )}
          {typeof run.best === 'string' && run.best && <span>{run.best}</span>}
        </p>
        {typeof entry.beyondNote === 'string' && entry.beyondNote && <p className={styles.muted}>{entry.beyondNote}</p>}
      </>
    )
  }

  // M-2: going offline while ready is said ONCE, here; a failure's sentence waits until the connection is back.
  const live = stateLine || (offline && ready ? { text: TOOL_COPY.offline } : feedback)
  if (ready && showPnl) panelMounted.current = true
  return (
    <div className={own.wrap} data-routine-block="" ref={wrap}>
      {body}
      {ready && panelMounted.current && <VsPnlPanel kind="routine" id={routineId} refreshKey={`${attempt}|${pnlTick}`} hidden={!showPnl} />}
      <div className={own.feedback} role="status" aria-live="polite" data-routine-live="">
        {live && <span>{live.text}</span>}
        {live?.retry && <button type="button" className={styles.btn} onClick={retry}>Try again</button>}
        {live?.readRetry && (
          <button type="button" data-read-retry="" className={styles.btn}
            onClick={() => { focusAfterRead.current = true; setAttempt((n) => n + 1) }}>Try again</button>
        )}
      </div>
    </div>
  )
}
