import { useEffect, useState } from 'react'
import { fmtShort } from '../signature/sigFormat'
import { etClock, sessionProgress } from './intradayPanels'
import styles from './TodayHeader.module.css'

/** Live / Provisional / Final, with the day and the clock as ONE item (owner 2026-12-01): "Live · Tue Dec 1 · 3:05 PM ET". */
function stateOf(live, dayText) {
  if (!live?.row) return { kind: 'final', text: `Final · ${dayText}` }
  return live.marketOpen
    ? { kind: 'live', text: `Live · ${dayText} · ${live.clock} ET` }
    : { kind: 'provisional', text: `Provisional · ${dayText} · ${live.clock} ET` }
}

const weekday = iso => {
  const d = new Date(`${iso}T12:00:00`)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { weekday: 'short' })
}

/** The clock, re-read every 30 s — enough for a session bar measured in minutes. */
function useNowMs() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])
  return now
}

/**
 * The Today header, ONE row in the Breadth tab bar's right side (owner 2026-12-01: "just like in the Market Monitor
 * page", where everything actionable sits to the right of the tabs): the live dot and state with the day and clock ·
 * the phase brief ("Under pressure ▾") · time to the close · `actions` (Layout ▾,
 * "+ Add chart"). `TodayTab` portals it into the tab bar; with no slot (tests, a bare mount) it renders in place.
 */
export default function TodayHeader({ rows, live, session, read, actions }) {
  const now = useNowMs()
  const today = rows?.[0] ?? null
  if (!today) return null

  const day = weekday(today.date)
  const state = stateOf(live, `${day ? `${day} ` : ''}${fmtShort(today.date)}`)
  const open = !!live?.marketOpen
  const clockMs = open && live?.asOf ? Date.parse(live.asOf) : now
  const clk = etClock(Number.isFinite(clockMs) ? clockMs : now)
  const prog = sessionProgress(clk.minutes, { open, weekday: clk.weekday })

  const chartsNote = session?.date && session.date !== today.date ? `Charts show ${fmtShort(session.date)}` : null

  return (
    <div className={styles.header} data-testid="today-header">
      <span className={styles.status}>
        <span className={styles.pulse} data-kind={state.kind} aria-hidden="true" />
        <span className={styles.state} data-kind={state.kind} data-testid="today-state">{state.text}</span>
      </span>
      {read}
      {chartsNote && <span className={styles.date} data-testid="intraday-session">{chartsNote}</span>}
      <div className={styles.session} data-testid="tile-session" data-state={prog.state}>
        <span className={styles.tileLabel}>{prog.label}</span>
        <div className={styles.bar} role="progressbar" aria-label="Session progress"
             aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(prog.pct * 100)}>
          <div className={styles.barFill} style={{ width: `${prog.pct * 100}%` }} />
        </div>
      </div>
      {actions && <div className={styles.actionsGroup}>{actions}</div>}
    </div>
  )
}
