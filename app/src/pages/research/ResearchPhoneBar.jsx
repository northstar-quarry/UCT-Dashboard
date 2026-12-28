// The phone stock page's top (UX audit 2026-12-27, finding 5): under the price, a light SVG line of daily closes with
// range chips, then the three things a member came to do, Chart · Alert · Watchlist. Before this, above the fold on a
// phone showed no chart at all and no way to act on the stock.
//
// ⛔ NOT the chart engine: `components/Sparkline.jsx` (pure SVG) over ONE `/api/bars/{sym}?tf=D&bars=252` read, sliced
// per range, the same read the holdings list's sparklines make. Fetched on the PHONE tier only (`useIsPhone`); the bar
// is CSS-hidden above 640 px, where the page already has room for its own header (desktop and tablet unchanged).
// Alert opens the ticker hub's own alert form over this page (`?hub=SYM&alert=auto`, lib/hubAlert.js): one alert form
// in the app, never a second. Watchlist opens the shared ticker menu on its list picker (TickerActionsMenu).
import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import useSWR from 'swr'
import Sparkline from '../../components/Sparkline'
import UIcon from '../../components/ui/UIcon'
import TickerActionsMenu, { useTickerActions } from '../../components/TickerActions'
import { useIsPhone } from '../../hooks/useBreakpoint'
import { chartsLinkPath } from '../../lib/chartDeepLink'
import styles from './ResearchPage.module.css'

/** Range chips: label -> daily bars shown (about a month, a quarter, a year of sessions). */
export const SPARK_RANGES = Object.freeze([['1M', 22], ['3M', 64], ['1Y', 252]])
const BARS = 252

const closesFetcher = (url) => fetch(url, { credentials: 'include' })
  .then((r) => (r.ok ? r.json() : null))
  .then((d) => (d?.bars || []).map((b) => Number(b?.c)).filter(Number.isFinite))

/** The closes a range shows: the last `n` of the series (all of it when shorter). Pure. */
export function rangeCloses(closes, n) {
  return Array.isArray(closes) ? closes.slice(-n) : []
}

export default function ResearchPhoneBar({ sym }) {
  const isPhone = useIsPhone()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [range, setRange] = useState('3M')
  const tickerActions = useTickerActions()
  const { data: closes } = useSWR(isPhone && sym ? `/api/bars/${encodeURIComponent(sym)}?tf=D&bars=${BARS}` : null, closesFetcher,
    { revalidateOnFocus: false })
  if (!sym) return null
  const n = (SPARK_RANGES.find(([k]) => k === range) || SPARK_RANGES[1])[1]
  const shown = rangeCloses(closes, n)
  const pct = shown.length > 1 && shown[0] ? (shown[shown.length - 1] / shown[0] - 1) * 100 : null
  const openAlert = () => navigate(`${pathname}?hub=${encodeURIComponent(sym)}&alert=auto`)
  return (
    <div className={styles.phoneBar} data-testid="research-phone-bar">
      <div className={styles.phoneSpark} data-testid="research-sparkline"
        aria-label={pct == null ? `${sym} price line` : `${sym} ${range}: ${pct >= 0 ? 'up' : 'down'} ${Math.abs(pct).toFixed(1)}%`} role="img">
        {shown.length > 1 ? <Sparkline values={shown} width="100%" height={64} /> : <div className={styles.phoneSparkEmpty} aria-hidden="true" />}
      </div>
      <div className={styles.phoneRanges} role="group" aria-label="Range">
        {SPARK_RANGES.map(([k]) => (
          <button key={k} type="button" className={`${styles.phoneRange} ${k === range ? styles.phoneRangeOn : ''}`}
            aria-pressed={k === range} onClick={() => setRange(k)}>{k}</button>
        ))}
        {pct != null && <span className={`${styles.phoneRangePct} ${pct >= 0 ? styles.up : styles.down}`}>{pct >= 0 ? '+' : '−'}{Math.abs(pct).toFixed(1)}%</span>}
      </div>
      <div className={styles.phoneActions}>
        <button type="button" className={styles.phoneAction} onClick={() => navigate(chartsLinkPath({ symbol: sym }))}>
          <UIcon name="equity" size={16} />Chart
        </button>
        <button type="button" className={styles.phoneAction} onClick={openAlert}>
          <UIcon name="bell" size={16} />Alert
        </button>
        <button type="button" className={styles.phoneAction} data-testid="research-add-to-list"
          onClick={(e) => tickerActions.openMenu(e, sym, { section: 'list' })}>
          <UIcon name="plus" size={16} />Watchlist
        </button>
      </div>
      {tickerActions.menu && <TickerActionsMenu menu={tickerActions.menu} onClose={tickerActions.closeMenu} />}
    </div>
  )
}
