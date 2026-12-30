import { measuresOf, cellOf, tooFewBare, fmtValue, cellSpeech, PF_CAP, SMALL_SAMPLE, figureNotesOf, signedValue } from './builtModel'
import { useCellGroup } from './cellGroup'
import { boardCount, CountLine, FigureNote, FigureNotes } from './Counts'
import styles from './builtViews.module.css'
import { snapshotStyles as s, toneOf } from '../SnapshotFrame'

/**
 * Built widgets (wave 8, Task 8.14): the Compare view. Each measure for this period beside the period it is
 * compared with ("vs <compareLabel>"), as two inline-SVG bars (`<rect>`) and the change between them. Rendered
 * from params alone. ⛔ An unknown on either side says so ("no data", "Not enough trades yet (n)"), and then no
 * change is worked out: a change against a missing number is not a number. Nor against a CAPPED one: a profit
 * factor at its cap ("5+") is "5 or more", so a difference from it is not known. A rate's change is in points
 * ("+5.0 pts"), never a percent of a percent.
 * Wave 10 (Task 10.18 fix round 1, W10-R11): the server's own sentences go under the CURRENT-period figure,
 * verbatim, as in NumberView (`figureNotesOf`): a max drawdown's dates and the stop-after line. A shared body
 * (W10-R7) and a payload without the keys draw none.
 */

/** The change from `then` to `now`, as text, or '' when it is not a number one can know. */
export function changeText(now, then, fmt) {
  if (typeof now !== 'number' || typeof then !== 'number') return ''
  if (fmt === 'pf' && (now >= PF_CAP || then >= PF_CAP)) return ''
  const diff = now - then
  if (fmt === 'pct' || fmt === 'pct_signed') return `${diff > 0 ? '+' : ''}${(diff * 100).toFixed(1)} pts`
  const t = fmtValue(diff, fmt === 'pf' ? 'ratio' : fmt)
  return diff > 0 && !t.startsWith('+') ? `+${t}` : t
}
const BAR_W = 220
const BAR_H = 10

/** A board's compare: the figure, its name, how far it moved and from what; the period it is held against is said once
 *  for all of them. A change in a plain number (how many trades) is neither good nor bad, so it takes no colour. */
function BoardCompare({ p, measures, value, compare, vsLabel, notes, onDrill, group }) {
  const counts = new Set(measures.map((m, k) => (m.kind === 'count' ? '' : boardCount(p, k + 1, m).text)).filter(Boolean))
  const small = measures.some((m, k) => cellOf(value, k + 1, m).small)
  return (
    <>
      <div className={styles.numbers} data-testid="built-compare-view" data-n={measures.length} style={{ '--jb-n': measures.length }} {...group.groupProps}>
        {measures.map((m, k) => {
          const now = tooFewBare(cellOf(value, k + 1, m))
          const then = compare ? tooFewBare(cellOf(compare, k + 1, m)) : null
          const label = m.label || `Measure ${k + 1}`
          const change = changeText(now.value, then?.value, m.fmt)
          const judged = signedValue(now) !== null || m.fmt === 'pct' || m.fmt === 'pf'
          const extent = Math.max(Math.abs(now.value ?? 0), Math.abs(then?.value ?? 0)) || 1
          const share = (c) => (typeof c?.value === 'number' ? `${Math.max(1, (Math.abs(c.value) / extent) * 100)}%` : 0)
          const drill = typeof onDrill === 'function' ? (el) => onDrill({}, label, el) : null
          const mark = group.itemProps(k, drill, `${label}: ${cellSpeech(now, m)}, vs ${vsLabel}: ${then ? cellSpeech(then, m) : 'no data'}`
            + `${change ? `, change ${change}` : ''}`)
          return (
            <div key={`m${k + 1}`} className={styles.metric}>
              <span className={`${styles.metricBody} ${drill ? styles.drillable : ''}`} {...mark}>
                <span className={`${styles.metricValue} ${typeof now.value !== 'number' ? styles.metricHidden : toneOf(signedValue(now))}`}>
                  {now.text}
                </span>
                <span className={styles.metricLabel}>{label}</span>
                <span className={styles.pair} aria-hidden="true">
                  <i style={{ width: share(now) }} data-dir={signedValue(now) === null ? undefined : now.value < 0 ? 'down' : 'up'} />
                  <i style={{ width: share(then) }} data-then="" />
                </span>
                <span className={styles.compareLine}>
                  {change && <span className={judged ? toneOf(now.value - then.value) : ''} data-change="">{change}</span>}
                  <span>{then ? `${change ? 'from' : 'was'} ${then.text}` : 'nothing to compare with'}</span>
                </span>
              </span>
            </div>
          )
        })}
      </div>
      <p className={styles.figFoot} data-testid="figure-foot">
        <span>{`Against ${vsLabel}`}</span>
        {(counts.size === 1 || small) && <span>{[counts.size === 1 ? [...counts][0] : '', small ? SMALL_SAMPLE : ''].filter(Boolean).join(', ')}</span>}
        {notes.map((n) => <FigureNote key={n.id} note={n} />)}
      </p>
    </>
  )
}

export default function CompareView({ params, onDrill, board = false }) {
  const p = params || {}
  const measures = measuresOf(p)
  const value = p.value && typeof p.value === 'object' ? p.value : {}
  const compare = p.compare && typeof p.compare === 'object' ? p.compare : null
  const vsLabel = typeof p.compareLabel === 'string' && p.compareLabel ? p.compareLabel : 'the period before'
  const group = useCellGroup()
  if (!measures.length) return <p className={s.empty}>{'This widget has nothing to show.'}</p>
  const notes = figureNotesOf(p)
  if (board) return <BoardCompare {...{ p, measures, value, compare, vsLabel, notes, onDrill, group }} />
  return (
    <div className={styles.numbers} data-testid="built-compare-view" {...group.groupProps}>
      {measures.map((m, k) => {
        const i = k + 1
        const now = cellOf(value, i, m)
        const then = compare ? cellOf(compare, i, m) : null
        const label = m.label || `Measure ${i}`
        const change = changeText(now.value, then?.value, m.fmt)
        const diff = change ? now.value - then.value : null
        const extent = Math.max(Math.abs(now.value ?? 0), Math.abs(then?.value ?? 0)) || 1
        const drill = typeof onDrill === 'function' ? (el) => onDrill({}, label, el) : null
        const mark = group.itemProps(k, drill, `${label}: ${cellSpeech(now, m)}, vs ${vsLabel}: ${then ? cellSpeech(then, m) : 'no data'}`
          + `${change ? `, change ${change}` : ''}`)
        return (
          <div key={`m${i}`} className={styles.metric}>
            <span className={`${styles.metricBody} ${drill ? styles.drillable : ''}`} {...mark}>
              <span className={styles.metricLabel}>{label}</span>
              <span className={`${styles.metricValue} ${now.hidden ? styles.metricHidden : toneOf(now.value)}`}>
                {now.text}
                {now.small && <span className={styles.badge}>{SMALL_SAMPLE}</span>}
              </span>
              {/* Fixed thickness at any width: the bars stretch across, never thicker (preserveAspectRatio none). */}
              <svg className={styles.compareBars} viewBox={`0 0 ${BAR_W} ${BAR_H * 2 + 4}`} width="100%"
                height={BAR_H * 2 + 4} preserveAspectRatio="none" aria-hidden="true">
                {typeof now.value === 'number' && (
                  <rect x={0} y={0} height={BAR_H} width={Math.max(1, (Math.abs(now.value) / extent) * BAR_W)}
                    className={now.value < 0 ? styles.barNeg : styles.barPos} />
                )}
                {typeof then?.value === 'number' && (
                  <rect x={0} y={BAR_H + 4} height={BAR_H} width={Math.max(1, (Math.abs(then.value) / extent) * BAR_W)}
                    className={styles.barThen} />
                )}
              </svg>
              <span className={styles.compareLine}>
                <span>{`vs ${vsLabel}`}</span>
                <span className={styles.compareThen}>{then ? then.text : 'no data'}</span>
                {change && <span className={toneOf(diff)}>{`Change ${change}`}</span>}
              </span>
            </span>
            {!now.hidden && <CountLine params={p} i={i} measure={m} />}
            <FigureNotes notes={notes} slot={k} />
          </div>
        )
      })}
      <FigureNotes notes={notes} count={measures.length} />
    </div>
  )
}
