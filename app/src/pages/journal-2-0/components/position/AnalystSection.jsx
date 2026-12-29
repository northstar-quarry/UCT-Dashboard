/** What the analysts say and UCT's own rating, folded. The share that says Buy stands beside the name. */
import { money, percent } from '../../../../lib/journal-2-0'
import { Fold } from '../pageParts'
import p from '../pageParts.module.css'
import styles from './PositionDetailPage.module.css'

const whole = (n) => percent(n, { dp: 0 })

export default function AnalystSection({ model, priceTarget, composite }) {
  if (!model && composite == null) return null
  const target = priceTarget?.consensus ?? priceTarget?.last_quarter?.avg ?? priceTarget?.median
  const foot = [
    Number.isFinite(target) && `Average price target ${/* privacy: price */ money(target)}`,
    composite != null && `UCT Rating ${composite}`,
  ].filter(Boolean)
  return (
    <Fold title="Analyst ratings" note={model ? `${whole(model.buyPct)} of ${model.total} say Buy` : `UCT Rating ${composite}`}>
      {model && (
        <>
          <p className={p.text}>{whole(model.buyPct)} of {model.total} analysts rate it Buy{model.label ? `. Taken together: ${model.label}.` : '.'}</p>
          <div className={styles.ratingBar} aria-hidden="true">
            <span className={styles.buy} style={{ width: `${model.buyPct * 100}%` }} />
            <span className={styles.hold} style={{ width: `${model.holdPct * 100}%` }} />
            <span className={styles.sell} style={{ width: `${model.sellPct * 100}%` }} />
          </div>
          <div className={styles.ratingLegend}>
            <span><i className={styles.buy} />Buy {whole(model.buyPct)}</span>
            <span><i className={styles.hold} />Hold {whole(model.holdPct)}</span>
            <span><i className={styles.sell} />Sell {whole(model.sellPct)}</span>
          </div>
        </>
      )}
      {foot.length > 0 && <p className={`${p.text} ${model ? styles.ratingFoot : ''}`}>{foot.join(' · ')}</p>}
    </Fold>
  )
}
