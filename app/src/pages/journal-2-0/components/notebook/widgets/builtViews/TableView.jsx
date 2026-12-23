import { signedValue, tableModelOf, boardModel, boardTable, sayOnce, anySmall } from './builtModel'
import { Small } from './Counts'
import { useCellGroup, drillFor } from './cellGroup'
import styles from './builtViews.module.css'
import { snapshotStyles as s, toneOf } from '../SnapshotFrame'

/**
 * Built widgets (wave 8, Task 8.13): the Table view. It lays out the view's own rows (`tableModelOf`, which every
 * view reads, so a shared widget's account names are numbered here too). Rendered from params alone; it never
 * fetches. Task 8.14: each row is focusable (one Tab stop, the arrow keys move), and Enter or a click opens the
 * rows behind it (`onDrill`, absent on a shared page). `rowName`: what a row is on a board ("Symbol", "Setup").
 */
export default function TableView({ params, onDrill, label = 'Widget rows, as captured', board = false, look = null, rowName = null }) {
  const raw = tableModelOf(params || {})
  const model = board ? sayOnce(boardTable(boardModel(raw), params)) : raw
  const group = useCellGroup()
  if (!model.rows.length) return <p className={s.empty}>{'No rows to show.'}</p>
  const marked = board && anySmall(model)
  return (
    <div className={s.tableWrap} data-testid="built-table-view" data-dense={look?.dense === 'compact' ? '' : undefined} data-marked={marked ? '' : undefined}>
      <table className={s.table} aria-label={label}>
        <thead>
          <tr>{model.columns.map((c) => <th key={c.key} scope="col">{board && /^n\d+$/.test(c.key) ? 'From' : board && rowName && c.key === 'label' ? rowName : c.label}</th>)}</tr>
        </thead>
        <tbody {...group.groupProps}>
          {model.rows.map((r, ri) => {
            const what = r.label2 ? `${r.label} · ${r.label2}` : r.label
            const drill = drillFor(onDrill, r, what)
            const mark = group.itemProps(ri, drill, what, { native: true })
            return (
              <tr key={r.key} {...mark} className={drill ? styles.drillRow : undefined}>
                {r.cells.map((c, i) => (
                  <td key={model.columns[i]?.key || i} title={c.full} className={c.hidden ? '' : toneOf(i > 0 ? (board ? signedValue(c) : c.value) : null)}>
                    {c.text}
                    {i === 0 && r.flagged && <span className={styles.flagged}>Flagged</span>}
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
