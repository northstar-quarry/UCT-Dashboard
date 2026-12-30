/** The company's numbers (statsModel, a closed list), folded. The market cap stands beside the name. */
import { Figure, Fold } from '../pageParts'
import p from '../pageParts.module.css'

export default function StatsSection({ rows }) {
  if (!rows?.length || rows.every((r) => r.value === '—')) return null
  const cap = rows.find((r) => r.label === 'Market cap')?.value
  return (
    <Fold title="Stats" note={cap && cap !== '—' ? `${cap} market cap` : null}>
      <div className={p.figures}>
        {rows.map((r) => <Figure key={r.label} name={r.label}>{r.value}</Figure>)}
      </div>
    </Fold>
  )
}
