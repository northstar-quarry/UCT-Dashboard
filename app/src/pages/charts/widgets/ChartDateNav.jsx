import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import styles from './ChartDateNav.module.css'
import { parseDate, maskMDY } from '../../../components/chart/dateText'
import { markFieldsSaved } from '../../../lib/reloadHolds'

// Time Navigator — the top-bar date box (MarketSmith-style). Sits between the
// timeframe buttons and the info fields. Type a date + Enter (or pick from the
// calendar) to jump so that day sits at the RIGHT edge; ◀/▶ step one bar; the ▾
// dropdown opens a month calendar + a list of every year the symbol has traded
// (click a year to frame that whole calendar year). All chart work is done by
// StockChart's imperative API, reached through `paneRef` (ChartPane handle):
//   goToDate(ms) · goToYear(y) · stepBar(dir) · ensureFullHistory() · getDateMeta()
// ⭐ (owner, 2026-11-27: scanning charts AT a past date) A HOST MAY TAKE THE JUMPS: `nav` ({goToDate, goToYear, stepBar})
// receives them instead of the pane, so the /charts widget can carry the date to every next symbol. While the host
// says the box is `anchored`, a "Latest" button (and Enter on an empty field) hands the date back (`onLatest`).

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S']

const fmtDate = (ms) => {
  if (!Number.isFinite(ms)) return ''
  const d = new Date(ms)
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}`
}

// M/D/YYYY -> UTC-midnight ms: THE one parser (chart/dateText.js), shared with the draft's warm

// Smart M/D/YYYY mask: the user types digits only and the slashes appear on their
// own. Month/day take 2 digits only when the first two form a valid value (so "15…"
// → 1/5, but "12…" → 12/…); the trailing year takes up to 4. Never requires a "/".
// The mask is shared with the Breadth Monitor's date box: `maskMDY` in components/chart/dateText.js.

// Exported so the Breadth Monitor reuses this exact calendar (breadth/BreadthDateNav.jsx).
// The Scanner widget's "As of" day (owner 11-28) reuses it too, with three optional extras: `intro` (a line above the
// date field), `yearNavigates` (a year in the list moves the calendar to that year instead of calling onPickYear),
// and `footer` (a row under the calendar).
// ⭐ (2026-12-02, never-seen paths row 7) Two optional hooks for a host that warms a date before it is picked
// (ChartDateNav below; the Breadth and Scanner calendars pass neither, and nothing changes for them):
//   `onWarm(text, ms)`: the popover's own date field, each draft (the header field's `onDraft` contract), and a day
//     PRESSED (pointer down: the date about to be picked, read ahead from the press; 2026-12-22);
//   `onRest(ms)`: the pointer or the keyboard focus RESTED on a day (that day) or on a year that a click would go to
//     (its Dec 31, what goToYear sets) for CALENDAR_REST_MS. Sweeping across a month names only the day rested on:
//     every enter restarts the one timer, every leave clears it.
/** How long the pointer or focus must stay on a day / year before `onRest` hears of it (ms). */
export const CALENDAR_REST_MS = 150
export function CalendarPopover({ anchor, seedMs, minMs, maxMs, years, loadingYears, onPickDate, onPickYear, onClose, themeVars, intro = null, yearNavigates = false, footer = null, onWarm = null, onRest = null }) {
  const ref = useRef(null)
  const restTimer = useRef(0)
  const unrest = () => { clearTimeout(restTimer.current); restTimer.current = 0 }
  const rest = (ms) => {
    unrest()
    if (onRest && Number.isFinite(ms)) restTimer.current = setTimeout(() => { restTimer.current = 0; onRest(ms) }, CALENDAR_REST_MS)
  }
  useEffect(() => () => clearTimeout(restTimer.current), [])
  const seed = Number.isFinite(seedMs) ? new Date(seedMs) : new Date()
  const [viewY, setViewY] = useState(seed.getUTCFullYear())
  const [viewM, setViewM] = useState(seed.getUTCMonth())
  // The currently-framed date (right edge) — gold-accented in the grid + year list.
  const sel = Number.isFinite(seedMs) ? new Date(seedMs) : null
  const selY = sel ? sel.getUTCFullYear() : null
  const selM = sel ? sel.getUTCMonth() : null
  const selD = sel ? sel.getUTCDate() : null

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.() }
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose?.() }
    window.addEventListener('keydown', onKey)
    const t = setTimeout(() => window.addEventListener('mousedown', onDown), 0)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); clearTimeout(t) }
  }, [onClose])

  const stepMonth = (delta) => {
    let m = viewM + delta, y = viewY
    while (m < 0) { m += 12; y -= 1 }
    while (m > 11) { m -= 12; y += 1 }
    setViewM(m); setViewY(y)
  }

  const grid = useMemo(() => {
    const first = new Date(Date.UTC(viewY, viewM, 1))
    const startDow = first.getUTCDay()
    const daysIn = new Date(Date.UTC(viewY, viewM + 1, 0)).getUTCDate()
    const cells = []
    for (let i = 0; i < startDow; i++) cells.push(null)
    for (let day = 1; day <= daysIn; day++) cells.push(day)
    return cells
  }, [viewY, viewM])

  // "Go to a date" (owner 11-15): type any date at the top of the calendar and jump there —
  // the same masked M/D/YYYY entry as the header field, so the calendar works on its own.
  const [typed, setTyped] = useState('')
  const typedMs = parseDate(typed)
  const goTyped = () => { if (typedMs != null) onPickDate(typedMs) }

  const W = 312
  const left = anchor ? Math.max(8, Math.min(anchor.left, window.innerWidth - W - 8)) : 40
  const top = anchor ? anchor.bottom + 4 : 60

  const inRange = (ms) => (
    (minMs == null || ms >= minMs - 86400000) && (maxMs == null || ms <= maxMs + 86400000)
  )

  return createPortal(
    <div ref={ref} className={styles.pop} style={{ left, top, width: W, ...(themeVars || {}) }} role="dialog" aria-label="Go to date">
      {intro && <div className={styles.popIntro}>{intro}</div>}
      <form className={styles.goRow} onSubmit={(e) => { e.preventDefault(); goTyped() }}>
        <input
          className={styles.goField}
          value={typed}
          placeholder="Go to a date  ·  M/D/YYYY"
          aria-label="Go to a date"
          spellCheck={false}
          inputMode="numeric"
          autoFocus
          onChange={(e) => { const t = maskMDY(e.target.value); setTyped(t); onWarm?.(t, parseDate(t, { whole: true })) }}
        />
        <button type="submit" className={styles.goBtn} disabled={typedMs == null}>Go</button>
      </form>
      <div className={styles.popBody}>
        <div className={styles.cal}>
          <div className={styles.calHead}>
            <button type="button" className={styles.calNav} onClick={() => stepMonth(-1)} aria-label="Previous month">
              <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 4 6 8l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
            <span className={styles.calTitle}>{MONTHS[viewM]} {viewY}</span>
            <button type="button" className={styles.calNav} onClick={() => stepMonth(1)} aria-label="Next month">
              <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
          </div>
          <div className={styles.calDow}>{DOW.map((d, i) => <span key={i}>{d}</span>)}</div>
          <div className={styles.calGrid}>
            {grid.map((day, i) => {
              if (day == null) return <span key={i} className={styles.calEmpty} />
              const ms = Date.UTC(viewY, viewM, day)
              const ok = inRange(ms)
              const isSel = viewY === selY && viewM === selM && day === selD
              return (
                <button
                  key={i}
                  type="button"
                  className={`${styles.calDay} ${isSel ? styles.calDaySel : ''}`}
                  disabled={!ok}
                  aria-current={isSel ? 'date' : undefined}
                  onClick={() => { unrest(); onPickDate(ms) }}
                  // ⚡ (2026-12-22, the date sweeps: SVCCU 30m 135 ms, BGIA 15m 138 ms, each a calendar day whose window the
                  // origin answered 66-69 ms after the click, with no read before it) A DAY PRESSED IS A DATE GOING TO BE
                  // PICKED: its window is read ahead from the press, as a typed date's is from its last digit (`onWarm`, the
                  // popover field's draft contract: the host's front read-ahead). The click lands one press-to-release later
                  // (60-120 ms) and joins that read. A hover stays the edge-only rest (`onRest`): only a press names a date.
                  onPointerDown={onWarm && ok ? (e) => { if (e.button > 0) return; unrest(); onWarm(fmtDate(ms), ms) } : undefined}
                  onMouseEnter={onRest && ok ? () => rest(ms) : undefined}
                  onMouseLeave={onRest ? unrest : undefined}
                  onFocus={onRest && ok ? () => rest(ms) : undefined}
                  onBlur={onRest ? unrest : undefined}
                >{day}</button>
              )
            })}
          </div>
        </div>
        <div className={styles.years}>
          <div className={styles.yearsLabel}>Year</div>
          <div className={styles.yearsScroll}>
            {loadingYears && <div className={styles.yearsHint}>loading…</div>}
            {years.map((y) => (
              <button
                key={y}
                type="button"
                className={`${styles.yearBtn} ${y === selY ? styles.yearBtnSel : ''}${yearNavigates && y === viewY && y !== selY ? ' ' + styles.yearBtnView : ''}`}
                aria-current={y === selY || undefined}
                onClick={() => { unrest(); if (yearNavigates) setViewY(y); else onPickYear(y) }}
                onMouseEnter={onRest && !yearNavigates ? () => rest(Date.UTC(y, 11, 31)) : undefined}
                onMouseLeave={onRest ? unrest : undefined}
                onFocus={onRest && !yearNavigates ? () => rest(Date.UTC(y, 11, 31)) : undefined}
                onBlur={onRest ? unrest : undefined}
              >{y}</button>
            ))}
          </div>
        </div>
      </div>
      {footer && <div className={styles.popFoot}>{footer}</div>}
    </div>,
    document.body,
  )
}

// ⭐ (2026-11-28, PR 1.2) `onDraft(text, ms)`: each draft as the member types it (the masked text, '' when the edit ends;
// `ms`: parseDate(text, {whole: true}), the date Enter will go to, or null while it is not one yet)
// without a date), so a host can warm the date before Enter (chart/dateWarm.js).
// ⭐ (2026-12-02) `onRest(ms)`: a calendar day or year the member RESTED on in the popover (CalendarPopover above), so a
// host can warm that date before the click. The popover's own date field speaks through `onDraft`, like the header
// field; a popover closed without a pick ends the draft (`onDraft('', null)`), as Escape does in the header field.
export default function ChartDateNav({ paneRef, themeVars = null, nav = null, anchored = false, onLatest = null, onDraft = null, onRest = null, atDate = null }) {
  const jump = () => nav || paneRef?.current
  const [meta, setMeta] = useState(null)
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState(null)
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState(false)
  const wentRef = useRef(false)   // (review of #3722, F3) Enter went to the draft's date: its blur leaves the warm running
  const sigRef = useRef('')
  const readRef = useRef(null)
  const navRef = useRef(nav)
  navRef.current = nav
  const caretRef = useRef(null)

  // Poll the chart's date meta so the field mirrors the right-edge date + bounds.
  // Cheap (one object read) and only re-renders when something actually changed.
  useEffect(() => {
    let alive = true, timer = 0
    const read = () => {
      if (!alive) return
      // lite: the five fields this field shows, not the Agent's full read-back (4×/s for the page's life)
      const m = paneRef?.current?.getDateMeta?.({ lite: true }) || null
      const sig = m ? `${m.rightMs}|${m.firstYear}|${m.lastYear}|${m.fullyLoaded}|${m.loading}` : 'null'
      if (sig !== sigRef.current) {
        sigRef.current = sig; setMeta(m)
        // (review of #2947, LOW 3) the host notes every view the chart shows (its unanchored newest bar is the present),
        // not only the ones a jump reads: a halted name's last bar never reads as "the present" for a typed date
        try { navRef.current?.note?.() } catch { /* the host's */ }
      }
    }
    const tick = () => { if (!alive) return; read(); timer = setTimeout(tick, 250) }
    readRef.current = read
    tick()
    return () => { alive = false; clearTimeout(timer) }
  }, [paneRef])
  // ⚡ (2026-12-29, the typed date) the chart was set to another date (`atDate`: `date|width`): the field shows it once the chart
  // has drawn there (its range is applied in its next frame), not at the poll's next turn: a layer Enter shows has its own box
  useEffect(() => {
    if (!atDate || typeof requestAnimationFrame !== 'function') return undefined
    let r = requestAnimationFrame(() => { r = requestAnimationFrame(() => { r = 0; readRef.current?.() }) })
    return () => { if (r) cancelAnimationFrame(r) }
  }, [atDate])

  const shown = editing ? draft : fmtDate(meta?.rightMs)

  const submit = () => {
    if (!String(draft || '').trim() && anchored && onLatest) { onLatest(); setEditing(false); return }   // a cleared date
    const ms = parseDate(draft)
    // (review of #3722, F3) a date that does not parse ends the draft: no hidden layer is left at it. A date gone to does
    // not: the host ends it when its date moves, and ending it here would abort the warm Go is about to read
    if (ms != null) { wentRef.current = true; jump()?.goToDate?.(ms) }
    else onDraft?.('', null)
    setEditing(false)
  }

  const years = useMemo(() => {
    if (!meta || meta.firstYear == null || meta.lastYear == null) return []
    const out = []
    for (let y = meta.lastYear; y >= meta.firstYear; y--) out.push(y)
    return out
  }, [meta])

  const openMenu = () => {
    if (caretRef.current) setAnchor(caretRef.current.getBoundingClientRect())
    setOpen(true)
    // Fill the year list back to the true origin — load full history without moving
    // the view. The list fills in over ~1s as the deeper bars land (polled above).
    if (meta && !meta.fullyLoaded) paneRef?.current?.ensureFullHistory?.()
  }

  return (
    <div className={styles.nav}>
      <button
        type="button"
        className={styles.step}
        title="Step back one bar"
        aria-label="Step back one bar"
        onClick={() => jump()?.stepBar?.(-1)}
      >◀</button>
      <input
        className={styles.field}
        value={shown}
        placeholder="M/D/YYYY"
        spellCheck={false}
        title="Go to a date — type and press Enter"
        data-guide="chart.goToDate"
        onFocus={(e) => { wentRef.current = false; setEditing(true); setDraft(fmtDate(meta?.rightMs)); requestAnimationFrame(() => e.target.select()) }}
        onChange={(e) => { const t = maskMDY(e.target.value); setDraft(t); onDraft?.(t, parseDate(t, { whole: true })) }}
        // (review of #3722, F3) leaving the field ends the draft too, except the blur that follows a Go (`wentRef`)
        // ...and it ends the quiet reload's hold (lib/reloadHolds.js): a date gone to (Enter, which blurs) is the chart's
        // committed view date, which the quiet reload carries over (lib/restoredView.js); a draft left without Enter is
        // dropped by this box itself (it shows the chart's date again), so nothing is left to lose. WHILE a date is typed
        // and not yet committed, the field holds.
        onBlur={(e) => { setEditing(false); if (!wentRef.current) onDraft?.('', null); wentRef.current = false; markFieldsSaved(e.currentTarget) }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); submit(); e.currentTarget.blur() }
          else if (e.key === 'Escape') { setEditing(false); onDraft?.('', null); e.currentTarget.blur() }
        }}
      />
      <button
        type="button"
        className={styles.step}
        title="Step forward one bar"
        aria-label="Step forward one bar"
        onClick={() => jump()?.stepBar?.(1)}
      >▶</button>
      {anchored && onLatest && (
        <button
          type="button"
          className={styles.step}
          title="Back to the latest bar: every next symbol opens at the present again"
          aria-label="Back to the latest bar"
          onClick={() => onLatest()}
        >Latest</button>
      )}
      <button
        ref={caretRef}
        type="button"
        className={styles.caret}
        title="Pick a date or year"
        aria-label="Pick a date or year"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        <svg width="9" height="6" viewBox="0 0 10 6" aria-hidden="true">
          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <CalendarPopover
          anchor={anchor}
          seedMs={meta?.rightMs}
          minMs={meta?.firstMs}
          maxMs={meta?.lastMs}
          years={years}
          loadingYears={meta ? !meta.fullyLoaded : false}
          onPickDate={(ms) => { jump()?.goToDate?.(ms); setOpen(false) }}
          onPickYear={(y) => { jump()?.goToYear?.(y); setOpen(false) }}
          onClose={() => { setOpen(false); onDraft?.('', null) }}
          themeVars={themeVars}
          onWarm={onDraft}
          onRest={onRest}
        />
      )}
    </div>
  )
}
