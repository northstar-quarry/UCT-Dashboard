import { measuresOf, countText, ADD_STOPS_HREF, SMALL_SAMPLE, anySmall, anyUntoldSmall, boardModel, tableModelOf } from './builtModel'
import InAppLink from '../../../../../../components/InAppLink'
import styles from './builtViews.module.css'
import { snapshotStyles as s, toneOf } from '../SnapshotFrame'

/**
 * Built widgets (wave 8, Task 8.14): the counts a member reads a figure by. Every average or rate says what it
 * was made from, in its own unit ("from 47 trades", "from 9 of 47 trades (38 have no stop)"), and a measure the
 * server marked with a coverage hint carries the door that fixes it ("Add stops to see R for more trades").
 */

/** The hint as a link (spec 5.2). The server's own sentence when it sent one. */
export function HintLink({ hint }) {
  if (!hint) return null
  return <InAppLink className={`${s.link} ${styles.hint}`} href={ADD_STOPS_HREF}>{hint}</InAppLink>
}

/** "Small sample" beside a figure: the words, or on a board only a screen reader's (there the figure itself is faded,
 *  `styles.faint`, and what that means is said once under the view: `SmallKey`, in the widget's foot line). */
export function Small({ board = false }) {
  return board
    ? <span className={styles.altCaption}>{`, ${SMALL_SAMPLE}`}</span>
    : <span className={styles.badge}>{SMALL_SAMPLE}</span>
}
// Views that fade a figure resting on a small sample.
const FADED = new Set(['bar', 'table', 'list'])
/** `params` drawn as `view`, or as a table: nothing where every figure rests on enough trades, or says its count itself. */
export function SmallKey({ params, view, asTable = false }) {
  if (!FADED.has(view) && !asTable) return null
  const faded = view === 'table' || asTable ? anyUntoldSmall : anySmall
  if (!faded(boardModel(tableModelOf(params), params), params)) return null
  return <p className={`${styles.caption} ${styles.smallKey}`} data-testid="small-key">Faded: small sample</p>
}

/** The classes of a board's figure that rests on a small sample: washed out, its sign's colour still told. */
export const faintOf = (c, sign) => (!c?.small ? '' : `${styles.faint} ${sign > 0 ? styles.valueUp : sign < 0 ? styles.valueDown : ''}`.trim())

/** A figure's count as a board says it: "63 trades", "58 of 63 trades, 5 have no stop". */
export function boardCount(params, i, measure) {
  const { text, hint } = countText(params?.value, i, measure, params?.coverage)
  return { text: text.replace(/^from /, '').replace('decisive ', '').replace(/ \((.*)\)$/, ', $1'), hint }
}

/** The count line under one total figure (Number, Compare, Progress). */
export function CountLine({ params, i, measure }) {
  const c = countText(params?.value, i, measure, params?.coverage)
  if (!c.text && !c.hint) return null
  return (
    <span className={styles.metricCount}>
      {c.text}
      {c.hint && <>{' '}<HintLink hint={c.hint} /></>}
    </span>
  )
}

/** Under a chart view: one line per measure whose count is short of what the widget read, so a bar of averages
 *  never hides that most trades had no stop. Nothing when every measure is known on every row. */
export function CoverageNote({ params, board = false }) {
  const p = params || {}
  const lines = measuresOf(p).map((m, k) => {
    const cov = Array.isArray(p.coverage) ? p.coverage[k] : null
    const short = cov && typeof cov.have === 'number' && typeof cov.total === 'number' && cov.have < cov.total
    return short ? { key: `c${k}`, label: m.label || `Measure ${k + 1}`, ...countText(p.value, k + 1, m, p.coverage) } : null
  }).filter(Boolean)
  if (!lines.length) return null
  // On a board one line is about the one thing drawn: it does not name it again. Two measures short of the same trades say it once.
  if (board && new Set(lines.map((l) => l.text)).size === 1) {
    const own = boardCount(p, Number(lines[0].key.slice(1)) + 1, measuresOf(p)[Number(lines[0].key.slice(1))])
    return (
      <ul className={styles.coverage} data-testid="built-coverage">
        <li>{own.text}{own.hint && <>{' '}<HintLink hint={own.hint} /></>}</li>
      </ul>
    )
  }
  return (
    <ul className={styles.coverage} data-testid="built-coverage">
      {lines.map((l) => (
        <li key={l.key}>
          {`${l.label}: ${l.text}`}
          {l.hint && <>{' '}<HintLink hint={l.hint} /></>}
        </li>
      ))}
    </ul>
  )
}

/** The payload's footnotes (a capped scan's path-dependent measures, a split's missing rows), under the body. */
export function Footnotes({ params }) {
  const list = Array.isArray(params?.footnotes) ? params.footnotes.filter((f) => typeof f === 'string' && f) : []
  if (!list.length) return null
  return (
    <ul className={styles.footnotes} data-testid="built-footnotes">
      {list.map((f, i) => <li key={`f${i}`}>{f}</li>)}
    </ul>
  )
}

/** Wave 10 (Task 10.18): one server sentence under a figure (`figureNotesOf`), verbatim. A stop-after line at the
 *  member's rule takes the danger ink (D-A4); its own words say "stop here", so the colour is never alone. */
export function FigureNote({ note, testId }) {
  return (
    <span className={`${styles.metricNote} ${note.atRule ? toneOf(-1) : ''}`} data-testid={testId || note.id}>
      {note.text}
    </span>
  )
}

/** A figure view's notes: those for `slot`, or with `slot` omitted, the ones no figure holds (after the figures). */
export function FigureNotes({ notes, slot, count }) {
  const mine = notes.filter((n) => (slot === undefined ? n.slot < 0 || n.slot >= count : n.slot === slot))
  if (!mine.length) return null
  if (slot === undefined) return <div className={styles.metric}>{mine.map((n) => <FigureNote key={n.id} note={n} />)}</div>
  return mine.map((n) => <FigureNote key={n.id} note={n} />)
}
