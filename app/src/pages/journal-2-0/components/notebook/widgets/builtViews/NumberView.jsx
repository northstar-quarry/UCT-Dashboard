import { signedValue, measuresOf, cellOf, SMALL_SAMPLE, figureNotesOf } from './builtModel'
import { useCellGroup } from './cellGroup'
import { boardCount, CountLine, FigureNote, FigureNotes, HintLink } from './Counts'
import styles from './builtViews.module.css'
import { snapshotStyles as s, toneOf } from '../SnapshotFrame'

/**
 * Built widgets (wave 8, Task 8.13): the Number view. One figure per measure (at most three), from the payload's
 * `value` (fixed keys v1..v3 / n1..n3 / s1..s3). Rendered from params alone; it never fetches.
 * ⛔ Never a zero for an unknown: a missing value reads "no data", a hidden one "Not enough trades yet (n)", and an
 * average or rate on a small sample carries the "small sample" badge beside its count.
 * Task 8.14: each figure says what it was made from (CountLine), and Enter or a click on it opens the rows behind
 * it (`onDrill`, absent on a shared page).
 * Wave 10 (Task 10.18): the server's own sentences under their figure, verbatim: a max drawdown's dates
 * (`drawdown.line`) and the stop-after line (`stop.line`). Placed under the plan's `max_drawdown` / `current_streak`
 * figure, or after the figures when the note carries no plan; absent keys (and a shared page, W10-R7) draw nothing.
 */

/** What goes under a board's figures, worked out once. `title` is the card's: a first figure it already names is not
 *  named again, a count that only repeats what that figure was made from is not drawn a second time ("Trades 63" beside
 *  "from 63 trades"), and a count true of every figure is said once. Exported for its test. */
export function boardFigures(p, measures, value, title, counts = true) {
  const all = measures.map((m, k) => ({ m, k, c: cellOf(value, k + 1, m), label: m.label || `Measure ${k + 1}`, count: boardCount(p, k + 1, m) }))
  const named = Boolean(title) && all[0]?.label === title
  const shown = all.filter((x) => !(named && x.k > 0 && x.m.kind === 'count' && x.c.value !== null && x.c.value === all[0].c.n))
  const isCount = (x) => x.m.kind === 'count'
  // a figure that is itself the count the others were made from says it for them
  const said = new Set(shown.filter(isCount).map((x) => x.c.value))
  const say = (x) => (!counts || isCount(x) || x.c.hidden || (said.has(x.c.n) && !/ of /.test(x.count.text)) ? '' : x.count.text)
  const own = named && say(shown[0])
  const rest = shown.filter((x) => say(x) && !(own && x === shown[0]))
  const one = new Set(shown.map(say).filter(Boolean)).size === 1
  const foot = one ? (own ? [] : [{ key: 'all', text: say(rest[0]) }]) : rest.map((x) => ({ key: `c${x.k}`, text: `${x.label}: ${say(x)}` }))
  const hint = counts ? shown.map((x) => x.count.hint).find(Boolean) || null : null
  return { figures: shown.map((x) => ({ ...x, named: named && x.k === 0, sub: named && x.k === 0 ? own || '' : x.label })), foot, hint }
}

/** A board's figures: the figure, what it is under it, then one quiet line for all of them. Every tile has the same
 *  three lines whether it has something to say on each or not, so the figures of a row of tiles stand on one line. */
function BoardNumbers({ p, measures, value, notes, onDrill, title, look, group }) {
  const { figures, foot, hint } = boardFigures(p, measures, value, title, look?.counts !== false)
  return (
    <>
      <div className={styles.numbers} data-testid="built-number-view" data-fig={look?.fig && look.fig !== 'auto' ? look.fig : undefined}
        data-align={look?.align === 'center' ? 'center' : undefined} data-lone={figures.length === 1 ? '' : undefined} data-n={figures.length} style={{ '--jb-n': figures.length }} {...group.groupProps}>
        {figures.map(({ m, k, c, label, named, sub }, at) => {
          const drill = typeof onDrill === 'function' ? (el) => onDrill({}, label, el) : null
          return (
            <div key={`m${k + 1}`} className={styles.metric} data-measure={m.key || undefined}>
              <span className={`${styles.metricBody} ${drill ? styles.drillable : ''}`} {...group.itemProps(at, drill, `${label}: ${c.text}${c.small ? `, ${SMALL_SAMPLE}` : ''}`)}>
                {named && <span className={styles.altCaption}>{label}</span>}
                <span className={`${styles.metricValue} ${typeof c.value !== 'number' ? styles.metricHidden : toneOf(signedValue(c))}`}>
                  {c.text}
                  {c.small && <span className={styles.badge}>{SMALL_SAMPLE}</span>}
                </span>
                <span className={styles.metricLabel}>{sub || '\u00a0'}</span>
              </span>
            </div>
          )
        })}
      </div>
      <p className={styles.figFoot} data-testid="figure-foot">
        {foot.map((f) => <span key={f.key}>{f.text}</span>)}
        {notes.map((n) => <FigureNote key={n.id} note={n} />)}
        {hint && <HintLink hint={hint} />}
      </p>
    </>
  )
}

export default function NumberView({ params, onDrill, title = null, board = false, look = null }) {
  const p = params || {}
  const measures = measuresOf(p)
  const value = p.value && typeof p.value === 'object' ? p.value : {}
  const group = useCellGroup()
  if (!measures.length) return <p className={s.empty}>{'This widget has nothing to show.'}</p>
  const notes = figureNotesOf(p)
  if (board) return <BoardNumbers {...{ p, measures, value, notes, onDrill, title, look, group }} />
  return (
    <div className={styles.numbers} data-testid="built-number-view" {...group.groupProps}>
      {measures.map((m, k) => {
        const i = k + 1
        const c = cellOf(value, i, m)
        const label = m.label || `Measure ${i}`
        const drill = typeof onDrill === 'function' ? (el) => onDrill({}, label, el) : null
        const mark = group.itemProps(k, drill, `${label}: ${c.text}${c.small ? `, ${SMALL_SAMPLE}` : ''}`)
        return (
          <div key={`m${i}`} className={styles.metric}>
            <span className={`${styles.metricBody} ${drill ? styles.drillable : ''}`} {...mark}>
              <span className={styles.metricLabel}>{label}</span>
              <span className={`${styles.metricValue} ${c.hidden ? styles.metricHidden : toneOf(c.value)}`}>
                {c.text}
                {c.small && <span className={styles.badge}>{SMALL_SAMPLE}</span>}
              </span>
            </span>
            {!c.hidden && <CountLine params={p} i={i} measure={m} />}
            <FigureNotes notes={notes} slot={k} />
          </div>
        )
      })}
      <FigureNotes notes={notes} count={measures.length} />
    </div>
  )
}
