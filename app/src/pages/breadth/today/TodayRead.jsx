import { Fragment, useEffect, useRef, useState } from 'react'
import { guardEscape } from '../escapeGuard'
import { registerShortcuts } from '../../command/shortcutRegistry'
import useSWR from 'swr'
import { composeRead } from '../views/theRead'
import { splitFigures } from '../views/theReadFigures'
import { analoguesKey, attributionKey } from '../views/breadthEndpoints'
import { drillProps } from '../views/breadthViewShared'
import { optionDefaults } from '../views/viewMetricConfig'
import { fmtDay } from '../signature/sigFormat'
import Cited from '../../../components/provenance/Cited'
import styles from './TodayTab.module.css'

/**
 * The read, inside the Today header card: one short line per clause, with the
 * signal of the day (and a notable divergence) folded in as lines of their own.
 *
 * ⛔ NO REQUEST FROM HERE. Same contract as `views/TheReadStrip.jsx`: a
 * null-fetcher `useSWR` is a cache read; `TodayTab` issues the two fetches
 * under the same keys (`breadthEndpoints.js`).
 */
export default function TodayRead({
  rows = [], ladderMetrics = [], signalMetric, signalReason, notableMetric, notableReason,
  currentRow, onDrill, compact = false, buttonOnly = false,
}) {
  const currentDate = rows[0]?.date ?? null
  const { data: analogueData } = useSWR(analoguesKey(Number(optionDefaults('analogues').matches ?? 5)), null)
  const { data: attributionData } = useSWR(attributionKey(currentDate, rows.length), null)
  const read = composeRead({
    rows, rowIdx: 0, ladderMetrics,
    analogueData: analogueData ?? null,
    attributionData: attributionData ?? null,
  })

  const signalLine = (kind, label, metric, reason) => metric ? (
    <li className={`${styles.readLine} ${metric.drillKey && onDrill ? styles.readDrill : ''}`}
        data-testid={`today-${kind}`} {...drillProps(metric, onDrill)}>
      <span className={styles.readKicker}>{label}</span>{' '}
      {metric.label} <b className={styles.readNum}>{metric.getFmt(currentRow)}</b>
      {reason ? <span className={styles.readFaint}> · {reason}</span> : null}
    </li>
  ) : null

  const lines = read.clauses.length + (signalMetric ? 1 : 0) + (notableMetric ? 1 : 0)

  const items = [
    ...read.clauses.map(c => {
      // Display only: an ISO date in a clause reads in the page's one date format.
      const text = c.text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, d => fmtDay(d))
      const words = splitFigures(text).map((part, i) => (
        i % 2 ? <b key={i} className={styles.readNum}>{part}</b> : <Fragment key={i}>{part}</Fragment>
      ))
      return (
        <li key={c.key} className={styles.readLine} data-testid={`the-read-clause-${c.key}`}>
          {c.citation ? <Cited row={c.citation.row}>{words}</Cited> : words}
        </li>
      )
    }),
    signalLine('signal', 'Signal of the day:', signalMetric, signalReason),
    signalLine('notable', 'Notable:', notableMetric, notableReason),
  ].filter(Boolean)

  if (buttonOnly) return <ReadButton items={items} windowLength={read.windowLength} />
  if (compact) return <CompactRead items={items} windowLength={read.windowLength} />

  return (
    <div className={styles.read} data-testid="the-read">
      <h3 className={styles.readTitle}>The read</h3>
      {items.length ? (
        <ul className={`${styles.readList} ${lines > 4 ? styles.readTwoCol : ''}`}>{items}</ul>
      ) : (
        <p className={styles.readFaint} data-testid="the-read-refusal">
          Nothing readable yet from the {read.windowLength} session{read.windowLength === 1 ? '' : 's'} loaded.
        </p>
      )}
    </div>
  )
}

/**
 * The read on one line (the Today header's slim row, 2026-12-01): its first line, ellipsized, and
 * "All n" opening the whole read in a Signature popover — so the intraday panels keep the height.
 */
function CompactRead({ items, windowLength }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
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
  return (
    <div className={styles.readCompact} data-testid="the-read" ref={ref}>
      <span className={styles.readCompactTitle}>The read</span>
      {items.length ? (
        <>
          <ul className={styles.readOne}>{items[0]}</ul>
          {items.length > 1 && (
            <button type="button" className={styles.readMore} aria-expanded={open}
                    onClick={() => setOpen(v => !v)} data-testid="the-read-more">
              {open ? 'Less' : `All ${items.length}`}
            </button>
          )}
          {open && (
            <div className={styles.readPop} role="dialog" aria-label="The read">
              <ul className={styles.readList}>{items}</ul>
            </div>
          )}
        </>
      ) : (
        <span className={styles.readFaint} data-testid="the-read-refusal">
          Nothing readable yet from the {windowLength} session{windowLength === 1 ? '' : 's'} loaded.
        </span>
      )}
    </div>
  )
}

/**
 * The read as ONE quiet button (calm cards, owner 2026-12-01: no generated sentence on the page
 * itself). The whole read opens in the same popover the compact line used.
 */
function ReadButton({ items, windowLength }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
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
  return (
    <div className={styles.readButtonWrap} data-testid="the-read" ref={ref}>
      <button type="button" className={styles.readButton} aria-expanded={open} aria-haspopup="dialog"
              onClick={() => setOpen(v => !v)} data-testid="the-read-more">
        The read
      </button>
      {open && (
        <div className={styles.readPop} role="dialog" aria-label="The read">
          {items.length ? (
            <ul className={styles.readList}>{items}</ul>
          ) : (
            <p className={styles.readFaint} data-testid="the-read-refusal">
              Nothing readable yet from the {windowLength} session{windowLength === 1 ? '' : 's'} loaded.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
