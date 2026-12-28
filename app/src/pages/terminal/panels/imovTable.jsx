// The contribution table IMOV draws for a theme (equal weight) and for a fund (each holding's weight).
import { WatchMark, usePanelLinkedSym } from '../../../components/terminal'
import { formatPercent } from '../../../lib/presentation/presentationPrimitives'
import { formatPts, tone } from './imovFormat'
import styles from './imovPanel.module.css'

/** `n`: the equal-weight divisor, or null when each row carries its own `weight` (a fund). */
export default function ContribTable({ title, rows, start, n = null, sym, onLoad, testId }) {
  const linked = usePanelLinkedSym()
  if (!rows.length) return null
  const weighted = n == null
  return (
    <div className={styles.tableBox}>
      <table className={styles.table} data-testid={testId} aria-label={title}>
        <caption className={styles.caption}>{title}</caption>
        <thead>
          <tr>
            <th scope="col">Symbol</th>
            {weighted && <th scope="col" title="Its share of the fund">Weight</th>}
            <th scope="col" title="The name's own return over the window">Return</th>
            <th scope="col" title={weighted ? 'Return × weight' : `Return ÷ ${n} (equal weight)`}>Contribution</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.sym} data-testid={`terminal-imov-row-${r.sym}`} className={r.sym === sym ? styles.mine : undefined}>
              <td>
                <button type="button" className={styles.rowBtn} data-loads={r.sym} onClick={() => onLoad(r.sym)} aria-current={linked === r.sym ? 'true' : undefined}
                  title={`Load ${r.sym} into the linked panels`}>
                  <span className={styles.rowNum}>{start + i + 1}</span>
                  <span className={styles.sym}>{r.sym}</span>
                  <WatchMark sym={r.sym} overlay />
                </button>
              </td>
              {weighted && <td>{formatPercent(r.weight, { decimals: 2 })}</td>}
              <td className={tone(r.ret)}>{formatPercent(r.ret, { decimals: 2, signed: true })}</td>
              <td className={tone(r.contrib)}>{formatPts(r.contrib)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
