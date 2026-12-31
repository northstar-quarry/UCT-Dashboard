import { signedValue, tableModelOf, boardModel, boardTable, sayOnce, NO_DATA } from './builtModel'
import { Small, faintOf } from './Counts'
import { sharedRow } from './ListView'
import { useCellGroup, drillFor } from './cellGroup'
import styles from './builtViews.module.css'
import { snapshotStyles as s, toneOf } from '../SnapshotFrame'

/**
 * Built widgets (wave 8, Task 8.13): the Table view. It lays out the view's own rows (`tableModelOf`, which every
 * view reads, so a shared widget's account names are numbered here too). Rendered from params alone; it never
 * fetches. Task 8.14: each row is focusable (one Tab stop, the arrow keys move), and Enter or a click opens the
 * rows behind it (`onDrill`, absent on a shared page). `rowName`: what a row is on a board ("Symbol", "Setup").
 */
export default function TableView({ params, onDrill, label = 'Widget rows, as captured', board = false, look = null, rowName = null, height: tall }) {
  const raw = tableModelOf(params || {})
  const model = board ? sayOnce(boardTable(boardModel(raw, params), params)) : raw
  const group = useCellGroup()
  if (!model.rows.length) return <p className={s.empty}>{'No rows to show.'}</p>
  // The rows share the card's room (its head row and the gap under it take about 36 px), up to a comfortable height.
  const row = board && look?.dense !== 'compact' ? sharedRow((Number(tall) || 0) - 36, model.rows.length, 40) : null
  const tone = (c, i) => {
    if (!board) return c.hidden ? '' : toneOf(i > 0 ? c.value : null)
    return `${c.hidden || (i > 0 && typeof c.value !== 'number') ? styles.valueDimText : toneOf(i > 0 ? signedValue(c) : null)} ${faintOf(c, signedValue(c))}`.trim()
  }
  return (
    <div className={s.tableWrap} data-testid="built-table-view" data-dense={look?.dense === 'compact' ? '' : undefined} data-shared={row ? '' : undefined} style={row ? { '--jb-row': `${row}px` } : undefined}>
      <table className={s.table} aria-label={label}>
        <thead>
          <tr>{model.columns.map((c) => <th key={c.key} scope="col">{board && rowName && c.key === 'label' ? rowName : c.label}</th>)}</tr>
        </thead>
        <tbody {...group.groupProps}>
          {model.rows.map((r, ri) => {
            const what = r.label2 ? `${r.label} · ${r.label2}` : r.label
            const drill = drillFor(onDrill, r, what)
            const mark = group.itemProps(ri, drill, what, { native: true })
            return (
              <tr key={r.key} {...mark} className={drill ? styles.drillRow : undefined}>
                {r.cells.map((c, i) => (
                  <td key={model.columns[i]?.key || i} title={[c.full, board && c.small ? 'Small sample' : ''].filter(Boolean).join(', ') || undefined} className={tone(c, i)}>
                    {board && c.text === NO_DATA ? <span aria-label={NO_DATA}>—</span> : c.text}
                    {i === 0 && r.flagged && <span className={styles.flagged}>Flagged</span>}
                    {i === 0 && r.option && <span className={styles.flagged}>Option</span>}
                    {c.small && <Small board={board} />}
                  </td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
