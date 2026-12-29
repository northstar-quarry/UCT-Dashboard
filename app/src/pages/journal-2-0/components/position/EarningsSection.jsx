/** Earnings per share by quarter, what was expected and what came, folded. The last surprise stands beside the name. */
import { Fold, Signed } from '../pageParts'
import p from '../pageParts.module.css'

const MAX_ROWS = 8
const num = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—')
const surprise = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`

export default function EarningsSection({ quarterly }) {
  const rows = (quarterly || []).filter((q) => q?.label).slice(-MAX_ROWS)
  if (!rows.length) return null
  const last = [...rows].reverse().find((q) => Number.isFinite(q.eps_surprise_pct))
  return (
    <Fold title="Earnings" note={last ? `${last.label}: ${surprise(last.eps_surprise_pct)} against the estimate` : null}>
      <table className={p.table}>
        <thead>
          <tr><th>Quarter</th><th>Expected</th><th>Actual</th><th>Surprise</th></tr>
        </thead>
        <tbody>
          {rows.map((q) => (
            <tr key={q.label}>
              <td>{q.label}</td>
              <td>{num(q.eps_estimate)}</td>
              <td>{num(q.eps_actual)}</td>
              <td>{Number.isFinite(q.eps_surprise_pct) ? <Signed n={q.eps_surprise_pct}>{surprise(q.eps_surprise_pct)}</Signed> : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Fold>
  )
}
