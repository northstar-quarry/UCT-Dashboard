// UCT Terminal — the first-run orientation (Wave 2, audit 2026-10-08).
//
// A short card under the command bar for a member with NO saved board yet: "What do you want to do?", a few everyday jobs, one
// press each (2026-12-27; it used to teach codes first and point at a button and a list the tabs shell does not have). It is dismissible, and the dismissal is remembered on the member's account
// (`terminal_orientation_seen`), so it never returns on another device. A member who already has
// a board never sees it. Since 2026-10-08 the board behind it is the two-panel first-visit board
// (CAL beside an SPY overview, boardModel `firstVisitLayout`).
import { useEffect, useState } from 'react'
import usePreferences from '../../hooks/usePreferences'
import { TERMINAL_LAYOUT_PREF } from './useTerminalLayout'
import { STARTER_BOARDS } from './starterBoards'
import styles from './TerminalShell.module.css'

export const ORIENTATION_PREF = 'terminal_orientation_seen'

/** What a new member can start with, in the words they would use. `board` = a ready-made board (starterBoards.js), `cmd` = one tool. */
export const FIRST_RUN_JOBS = Object.freeze([
  { say: 'Find strong stocks', board: 'leaders' },
  { say: 'See why a stock is moving', cmd: 'NVDA MOVE' },
  { say: 'Read everything on one stock', cmd: 'NVDA PAGE' },
  { say: 'See who reports earnings', board: 'earnings-season' },
  { say: 'Follow big options money', board: 'options-flow' },
  { say: 'Work out a position size', cmd: 'SIZE' },
  { say: 'See every tool', board: 'all-tools' },
])
/** Lines the card shows as examples of plain typing; each runs when pressed (FirstRunCard.test.jsx reads them through the reader). */
export const FIRST_RUN_SAY = Object.freeze(['why is NVDA moving', 'who reports this week', 'best stocks right now'])

export default function FirstRunCard({ onTry, onStarter, plain = false }) {
  const { prefs, setPref, loading } = usePreferences()
  // Eligibility is decided ONCE, when preferences have loaded: a member with no saved board.
  // The first command saves a board, and the card must not vanish under the member's cursor.
  const [eligible, setEligible] = useState(null)
  useEffect(() => {
    if (loading || eligible !== null) return
    setEligible(prefs?.[TERMINAL_LAYOUT_PREF] == null && !prefs?.[ORIENTATION_PREF])
  }, [loading, prefs, eligible])
  const [dismissed, setDismissed] = useState(false)
  if (!eligible || dismissed || prefs?.[ORIENTATION_PREF]) return null
  // A literal key at the write site, so the preference census can read it (S5 CP2 additions-only rail).
  const dismiss = () => { setDismissed(true); setPref('terminal_orientation_seen', '1') }
  const go = (job) => {
    const starter = job.board && STARTER_BOARDS.find((b) => b.id === job.board)
    if (starter) onStarter?.(starter)
    else onTry?.(job.cmd)
  }
  return (
    <section className={styles.firstRun} aria-labelledby="terminal-firstrun-title" data-testid="terminal-firstrun">
      <h2 id="terminal-firstrun-title" className={styles.firstRunTitle}>What do you want to do?</h2>
      <button type="button" className={styles.firstRunHide} onClick={dismiss} data-testid="terminal-firstrun-dismiss">Hide this</button>
      <div className={styles.firstRunJobs}>
        {FIRST_RUN_JOBS.map((j) => (
          <button key={j.say} type="button" className={styles.firstRunJob} onClick={() => go(j)} data-testid={`terminal-firstrun-${j.board || j.cmd.replace(/\s+/g, '-')}`}>{j.say}</button>
        ))}
      </div>
      {plain && (
        <p className={styles.firstRunSay}>Or type it in the box, like{' '}
          {FIRST_RUN_SAY.map((t, i) => (
            <span key={t}>{i ? (i === FIRST_RUN_SAY.length - 1 ? ' or ' : ', ') : ''}<button type="button" className={styles.firstRunLine} onClick={() => plain(t)} data-testid={`terminal-firstrun-say-${i}`}>{t}</button></span>
          ))}.
        </p>
      )}
    </section>
  )
}
