/**
 * DockCoin: the Overview of a COIN, in the Company panel, the phone's company sheet and the Stock Profile widget (2026-12-26).
 *
 * A coin files nothing and reports nothing, so none of a company's questions are asked of it: its card is its size, its year and
 * its trend, all read by the server from the candles its chart draws (`api/services/crypto_facts.py company`).
 */
import useMobileSWR from '../../../hooks/useMobileSWR'
import CompanyLogo from '../../../components/CompanyLogo'
import { pairPrice } from '../../../lib/cryptoPairs'
import { fmtShares, fmtVol } from '../../../utils/profileFormat'
import styles from './dockPanels.module.css'

const jsonFetcher = (url) => fetch(url).then((r) => (r.ok ? r.json() : null))
const fin = (v) => typeof v === 'number' && Number.isFinite(v)
const pct = (v) => (fin(v) ? `${v > 0 ? '+' : ''}${v.toFixed(1)}%` : '—')
const tone = (v) => (fin(v) ? (v >= 0 ? styles.pos : styles.neg) : '')
const usd = (v) => (fin(v) ? `$${pairPrice(v)}` : '—')

function Row({ k, v, cls = '', p, pending }) {
  const empty = v === '—'
  return (
    <div className={styles.mRow}>
      <span className={styles.mKey}>{k}</span>
      {pending && empty ? <span className={styles.mValSkel} aria-label="loading" />
        : <span className={`${styles.mVal}${p ? ` ${styles.mValP}` : ''}${empty ? ` ${styles.mValEmpty}` : ''} ${cls}`}>{v}</span>}
    </div>
  )
}

const Group = ({ title, first, children }) => (
  <div className={`${styles.mGroup}${first ? ` ${styles.mGroupFirst}` : ''}`}>
    <div className={styles.mGroupLabel}>{title}</div>
    <div className={styles.mGrid}>{children}</div>
  </div>
)

export default function DockCoin({ sym, header = true }) {
  const { data, isLoading } = useMobileSWR(sym ? `/api/fundamentals-full/${encodeURIComponent(sym)}` : null, jsonFetcher,
    { refreshInterval: 300000, dedupingInterval: 60000, revalidateOnFocus: false })
  const d = data || {}
  const c = d.changes || {}
  const off = (level) => (fin(d.price) && fin(level) && level > 0 ? (d.price / level - 1) * 100 : null)
  const row = (k, v, more = {}) => <Row k={k} v={v} pending={!!isLoading} {...more} />
  const change = (k, v, p) => row(k, pct(v), { cls: tone(v), p })
  return (
    <div className={styles.profile} data-testid="dock-coin">
      {header && (
        <header className={styles.ih}>
          <div className={styles.ihTop}>
            <CompanyLogo sym={sym} size={26} name={d.name || sym} round />
            <div className={styles.ihId}>
              <div className={styles.ihName}>{d.name || sym}</div>
              <div className={styles.ihMeta}>{d.rank ? `Crypto  ·  #${d.rank} by market cap` : 'Crypto'}</div>
            </div>
          </div>
        </header>
      )}
      <section className={header ? `${styles.section} ${styles.layerBreak}` : styles.section}>
        <Group title="Size" first>
          {row('Market Cap', d.market_cap || '—', { p: true })}
          {row('Avg $ Vol (30d)', fmtVol(d.avg_dollar_vol), { p: true })}
          {row('Circulating', fmtShares(d.supply))}
          {!header && row('Rank', d.rank ? `#${d.rank}` : '—')}
        </Group>
        <Group title="Performance">
          {change('1 Week', c['1w'])}
          {change('30 Days', c['1m'], true)}
          {change('90 Days', c['3m'])}
          {change('YTD', c.ytd, true)}
          {change('1 Year', c['1y'])}
        </Group>
        <Group title="52-Week Range">
          {row('52W High', usd(d.fifty_two_week_high))}
          {change('Off 52W High', off(d.fifty_two_week_high), true)}
          {row('52W Low', usd(d.fifty_two_week_low))}
          {change('Above 52W Low', off(d.fifty_two_week_low))}
        </Group>
        <Group title="Trend">
          {row('RSI (14)', fin(d.rsi14) ? d.rsi14.toFixed(1) : '—')}
          {row('ADR %', fin(d.adr_pct) ? `${d.adr_pct.toFixed(1)}%` : '—')}
          {change('vs 50-Day', d.pct_vs_sma50)}
          {change('vs 200-Day', d.pct_vs_sma200)}
        </Group>
      </section>
    </div>
  )
}
