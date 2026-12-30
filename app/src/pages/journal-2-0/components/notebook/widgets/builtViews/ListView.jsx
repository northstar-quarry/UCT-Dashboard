import { tableModelOf, measuresOf, cellSpeech, signedValue, boardModel, NO_DATA } from './builtModel'
import { Small, faintOf } from './Counts'
import { useCellGroup, drillFor } from './cellGroup'
import styles from './builtViews.module.css'
import { snapshotStyles as s, toneOf } from '../SnapshotFrame'

/**
 * Built widgets (wave 8, Task 8.14): the List view. Each row the widget read (a trade, a position, a day), newest
 * first, with its values and a small inline-SVG bar for the first one (`<rect>`). A flagged trade is listed and
 * says "Flagged", an option trade "Option". Never a fetch; Enter or a click on a row opens the rows behind it.
 */
const BAR_W = 60
const BAR_H = 8

/** The row height that lets `n` rows share the frame's room, never over `most`. Rows that would have to be shorter than
 *  `least` to fit keep their own height (null) and the frame scrolls. */
export const ROW_LEAST = 26
export function sharedRow(room, n, most, least = ROW_LEAST) {
  const h = n > 0 ? Math.floor((Number(room) || 0) / n) : 0
  return h >= least ? Math.min(most, h) : null
}

export default function ListView({ params, onDrill, height: tall, board = false, look = null }) {
  const p = params || {}
  const raw = tableModelOf(p)
  const model = board ? boardModel(raw, p) : raw
  const measures = measuresOf(p)
  const group = useCellGroup()
  if (!model.rows.length) return <p className={s.empty}>{'No rows to show.'}</p>
  const extent = Math.max(0, ...model.rows.map((r) => Math.abs(r.values[0]?.value ?? 0))) || 1
  const bars = look?.bars !== false
  const row = board && look?.dense !== 'compact' ? sharedRow(tall, model.rows.length, 38) : null
  return (
    <ul className={styles.list} data-testid="built-list-view" data-dense={look?.dense === 'compact' ? '' : undefined} aria-label={`${measures[0]?.label || 'Rows'}, each row`}
      data-bars={board && bars ? '' : undefined} style={board ? { '--jb-cols': Math.max(1, measures.length), ...(row ? { '--jb-row': `${row}px` } : {}) } : undefined}
      {...group.groupProps}>
      {model.rows.map((r, i) => {
        const what = r.label2 ? `${r.label} · ${r.label2}` : r.label
        const v = r.values[0]?.value
        return (
          <li key={r.key} className={`${styles.listRow} ${onDrill ? styles.drillable : ''}`}
            title={`${what}${r.option ? ', option trade' : ''}: ${r.values.map((c, k) => `${measures[k]?.label || ''} ${cellSpeech(c, measures[k])}`.trim()).join('; ')}`}
            {...group.itemProps(i, drillFor(onDrill, r, what), what, { native: true })}>
            <span className={styles.listLabel}>
              {board ? <span className={r.label2 ? styles.listName : undefined}>{r.label}</span> : r.label}
              {r.label2 && <span className={styles.listSub}>{r.label2}</span>}
              {r.flagged && <span className={styles.flagged}>Flagged</span>}
              {r.option && <span className={`${styles.flagged} ${styles.listKind}`}>Option</span>}
            </span>
            {/* On a board every row's bar starts at one place and has the room between the name and the figures. */}
            {board && bars && (
              <span className={styles.listTrack} aria-hidden="true">
                {typeof v === 'number' && <i style={{ width: `${Math.max(0.6, (Math.abs(v) / extent) * 100)}%` }} data-dir={v < 0 ? 'down' : 'up'} />}
              </span>
            )}
            {!board && (
              <svg className={styles.listBar} viewBox={`0 0 ${BAR_W} ${BAR_H}`} width={BAR_W} height={BAR_H} aria-hidden="true">
                {typeof v === 'number' && (
                  <rect x={0} y={0} height={BAR_H} width={Math.max(1, (Math.abs(v) / extent) * BAR_W)}
                    className={v < 0 ? styles.barNeg : styles.barPos} />
                )}
              </svg>
            )}
            {r.values.map((c, k) => (
              <span key={`v${k}`} className={`${styles.listValue} ${c.hidden || (board && typeof c.value !== 'number') ? styles.valueDimText : toneOf(board ? signedValue(c) : c.value)} ${board ? faintOf(c, signedValue(c)) : ''}`}>
                {board && c.text === NO_DATA ? <span aria-label={NO_DATA}>—</span> : c.text}
                {c.small && <Small board={board} />}
              </span>
            ))}
          </li>
        )
      })}
    </ul>
  )
}
