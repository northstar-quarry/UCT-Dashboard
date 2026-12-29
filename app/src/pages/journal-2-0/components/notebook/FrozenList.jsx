import { basicLookStyle } from '../../../charts/density/basicLookStyle'
import { useThemeVersion } from '../../../../lib/theme'
import { onChart } from '../../lib/planColors'
import styles from './FrozenList.module.css'

// Journal Widgets — the shared FROZEN LIST renderer for list-shaped captures
// (scanner results, watchlists). Deliberately NOT the live Watchlists page:
// that is a page-grade component (global keydown, TickerActions writes,
// prefetch warms, live price plumbing) — the same renderer-disqualification
// the P2 audit gave periodsort. A capture is a ranked list of symbols with
// the numbers as they stood; this renders exactly that, read-only, from the
// frozen payload. Same idiom as ChartEmbed being chart-specific: an
// embedComponent is a first-class registry concept, not a fork.

// A number the source did not have is null, which is not 0.
const num = (v) => (v == null || v === '' ? NaN : Number(v))
const fmtPrice = (v) => (Number.isFinite(num(v)) ? num(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : null)
const fmtChg = (v) => {
  const n = num(v)
  if (!Number.isFinite(n)) return null
  return `${n > 0 ? '+' : ''}${n.toFixed(Math.abs(n) < 10 ? 2 : 1)}%`
}

/** The look's own ground (a gradient's upper color), for the words that are green or red on it. */
const groundOf = (style) => /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/i.exec(style?.background || '')?.[0] || null

export default function FrozenList({ title, subtitle, asOf, rows, extraLabel, look = null }) {
  const list = Array.isArray(rows) ? rows : []
  useThemeVersion()
  const dress = basicLookStyle(look)
  const ground = groundOf(dress)
  return (
    // `look`: the member's own list of this kind on /charts (useBoardWidgetLook); null = the site theme.
    <div className={`${styles.root} ${dress ? styles.dressed : ''}`}
      style={dress ? { ...dress, '--list-up': look.upColor || onChart('--gain', ground), '--list-down': look.downColor || onChart('--loss', ground) } : undefined}>
      <div className={styles.head}>
        <span className={styles.title}>{title}</span>
        {subtitle ? <span className={styles.subtitle}>{subtitle}</span> : null}
        {asOf ? <span className={styles.asOf}>{asOf}</span> : null}
      </div>
      {list.length === 0 ? (
        <div className={styles.empty}>Nothing was on this list when it was saved.</div>
      ) : (
        // Wave 8 (8A): a named list -- the frozen rows ARE a ranked list, and a
        // screen reader should hear how many and what they are. The figure
        // around it is the embed's (ScannerEmbed/WatchlistEmbed/ThemesEmbed).
        <div role="list" aria-label={title}>
          {list.map((r, i) => {
            const chg = fmtChg(r.chgPct)
            const price = fmtPrice(r.price)
            return (
              <div key={`${r.sym || r.label || i}`} className={styles.row} role="listitem">
                <span className={styles.sym}>{r.sym || r.label}</span>
                {r.note ? <span className={styles.note} title={r.note}>{r.note}</span> : <span className={styles.note} />}
                {r.extraValue != null && (
                  <span className={styles.extra}>{extraLabel ? `${extraLabel} ` : ''}{r.extraValue}</span>
                )}
                {price && <span className={styles.price}>${price}</span>}
                {chg && (
                  <span className={`${styles.chg} ${Number(r.chgPct) > 0 ? styles.up : Number(r.chgPct) < 0 ? styles.down : ''}`}>
                    {chg}
                  </span>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
