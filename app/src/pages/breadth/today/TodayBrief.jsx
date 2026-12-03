import { useEffect, useRef, useState } from 'react'
import { guardEscape } from '../escapeGuard'
import { registerShortcuts } from '../../command/shortcutRegistry'
import useSWR from 'swr'
import { composeRead } from '../views/theRead'
import { analoguesKey, attributionKey } from '../views/breadthEndpoints'
import { optionDefaults } from '../views/viewMetricConfig'
import styles from './TodayBrief.module.css'
import { briefRows, leadOf, sentenceCase } from './briefRows'

/**
 * The Today brief (owner 2026-12-01: the read "looks like a bunch of slop … a lot of noise"). ONE button in the header
 * named for the market phase ("Under pressure ▾"); it opens a short brief: the phase, one sentence on participation
 * (with the cards' own live number), then labeled rows, one fact each, always in the same order. It replaces the
 * separate phase chip and "The read" button, and drops the jargon lines ("on the ladder", "Signal of the day",
 * "Notable").
 *
 * ⛔ NO REQUEST FROM HERE: the analogues and attribution answers are cache reads (TodayTab fetches them under the same
 * keys, breadthEndpoints.js), as TodayRead did.
 */
export default function TodayBrief({ rows = [], ladderMetrics = [], phase = null, liveLevel = null }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  const currentDate = rows[0]?.date ?? null
  const { data: analogueData } = useSWR(analoguesKey(Number(optionDefaults('analogues').matches ?? 5)), null)
  const { data: attributionData } = useSWR(attributionKey(currentDate, rows.length), null)
  const read = composeRead({ rows, rowIdx: 0, ladderMetrics, analogueData: analogueData ?? null, attributionData: attributionData ?? null })

  useEffect(() => {
    if (!open) return undefined
    const onDown = e => { if (!ref.current?.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [open])
  // Escape, through the shortcut registry (TERM-063)
  useEffect(() => {
    if (!open) return undefined
    try { return registerShortcuts({ 'breadth.popoverEscape': guardEscape(() => setOpen(false)) }) } catch { return undefined }
  }, [open])

  const seeSignals = () => {
    setOpen(false)
    document.getElementById('signals-today')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
  }
  const title = phase ? sentenceCase(phase) : 'Today'
  const lead = leadOf(read.clauses.find(c => c.key === 'regime'), liveLevel)
  const items = briefRows(read, { todayDate: currentDate, onSeeSignals: seeSignals })

  return (
    <div className={styles.wrap} ref={ref} data-testid="the-read">
      <button type="button" className={styles.button} aria-expanded={open} aria-haspopup="dialog"
              onClick={() => setOpen(v => !v)} data-testid="the-read-more">
        {title}
        <svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true" className={styles.caret}>
          <path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className={styles.pop} role="dialog" aria-label="Today's brief" data-testid="today-brief">
          <div className={styles.kicker}>Market phase</div>
          <div className={styles.title}>{title}</div>
          {lead && <p className={styles.lead} data-testid="brief-lead">{lead}</p>}
          {items.length ? (
            <dl className={styles.rows}>
              {items.map(r => (
                <div key={r.key} className={styles.row} data-testid={`brief-${r.key}`}>
                  <dt>{r.label}</dt><dd>{r.body}</dd>
                </div>
              ))}
            </dl>
          ) : !lead ? (
            <p className={styles.lead} data-testid="the-read-refusal">
              Nothing readable yet from the {read.windowLength} session{read.windowLength === 1 ? '' : 's'} loaded.
            </p>
          ) : null}
        </div>
      )}
    </div>
  )
}
