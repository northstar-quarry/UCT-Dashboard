// The phone stock page's top (UX audit 2026-12-27, finding 5): under the price, a light line of daily closes with range
// chips, then the three things a member came to do: Chart · Alert · Watchlist. Before this, a phone showed no chart
// above the fold on /research/SYM and no way to act on the stock.
//
// ⛔ NOT the chart engine, and NO bars URL of its own (components/chart/rails/oneKey.census.test.js). The closes are
// the Screener rows' own price line: one GET /api/screener/sparks (api/services/screener/sparks.py: about three months
// of daily closes from the server's local store, cached there, never a provider call), drawn by
// components/Sparkline.jsx (pure SVG). So the ranges are the ones that series holds: 1W, 1M, 3M.
// Phone only (`useIsPhone`): above 640 px this renders nothing and asks for nothing (tablet and desktop unchanged).
// Alert opens the ticker hub's own alert form over this page (`?hub=SYM&alert=auto`, lib/hubAlert.js): one alert form
// on the phone, never a second. Watchlist opens the shared ticker menu on its list picker (TickerActions.jsx), as the
// hub's own "Add to list" does.
import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import useSWR from 'swr'
import Sparkline from '../../components/Sparkline'
import UIcon from '../../components/ui/UIcon'
import TickerActionsMenu, { useTickerActions } from '../../components/TickerActions'
import { sectionFetcher } from '../../components/research/sections/sectionFetch'
import { useIsPhone } from '../../hooks/useBreakpoint'
import { chartsLinkPath } from '../../lib/chartDeepLink'
import { HUB_PARAM } from '../../lib/hubLink'
import { HUB_ALERT_PARAM } from '../../lib/hubAlert'
import { formatPercent } from '../../lib/presentation/presentationPrimitives'
import styles from './ResearchPage.module.css'

/** Range chips: the label, how many daily closes it draws (the sessions it covers, plus the close it is measured
 *  from), and how a screen reader says it. The longest is the whole series the endpoint answers (63 sessions). */
export const SPARK_RANGES = Object.freeze([
  Object.freeze({ key: '1W', closes: 6, name: '1 week' }),
  Object.freeze({ key: '1M', closes: 22, name: '1 month' }),
  Object.freeze({ key: '3M', closes: 63, name: '3 months' }),
])
const DEFAULT_RANGE = '3M'

/** The endpoint the Screener's rows read (pages/screener/focus/useSparks.js), asked for this one name. One symbol's
 *  closes, not the answer of a screen: components/provenance/panelAdoption.baseline.json says so (not-a-result-set). */
export const sparksUrl = (sym) => `/api/screener/sparks?tickers=${encodeURIComponent(sym)}`

/** The closes a range draws: the last `n` of the series (all of it when shorter). Pure. */
export function rangeCloses(closes, n) {
  return Array.isArray(closes) ? closes.slice(-n) : []
}

/** The percent change across the closes drawn, first to last; null when there are fewer than two. Pure. */
export function rangeChange(shown) {
  if (!Array.isArray(shown) || shown.length < 2 || !(shown[0] > 0)) return null
  return (shown[shown.length - 1] / shown[0] - 1) * 100
}

export default function ResearchPhoneBar({ sym }) {
  const isPhone = useIsPhone()
  return isPhone && sym ? <PhoneBar sym={String(sym).toUpperCase()} /> : null
}

function PhoneBar({ sym }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [range, setRange] = useState(DEFAULT_RANGE)
  const tickerActions = useTickerActions()
  // The research page's own fetcher: it throws on a failed read (after its one warm retry), so SWR holds the error
  // and is told not to ask again by itself: the line's empty room is never drawn a second time on this visit.
  const { data, error } = useSWR(sparksUrl(sym), sectionFetcher, { revalidateOnFocus: false, shouldRetryOnError: false })
  // undefined while the first answer is on the way; [] when there is no line to draw (the store holds no bars for
  // this name, the plan does not include the read, or the read failed). No line is drawn then, and nothing is claimed.
  const answered = data?.sparks?.[sym]?.c
  const closes = data === undefined && !error ? undefined : Array.isArray(answered) ? answered : []
  const picked = SPARK_RANGES.find((r) => r.key === range) || SPARK_RANGES[SPARK_RANGES.length - 1]
  const shown = rangeCloses(closes, picked.closes)
  const pct = rangeChange(shown)
  const hasLine = shown.length > 1
  // The hub's URL door (components/mobile/TickerHubUrlDoor.jsx) opens the hub on its alert form and strips the two
  // params again. Replaced, not pushed: Back still leaves the page in one step.
  const openAlert = () => {
    const p = new URLSearchParams(location.search)
    p.set(HUB_PARAM, sym)
    p.set(HUB_ALERT_PARAM, 'auto')
    navigate({ pathname: location.pathname, search: `?${p.toString()}`, hash: location.hash }, { replace: true, state: location.state })
  }
  return (
    <div className={styles.phoneBar} data-testid="research-phone-bar">
      {/* The line's room is held while its closes are on the way (nothing below moves when they land); a name with no
          line to draw gets no empty box and no chips, only the actions. */}
      {(closes === undefined || hasLine) && (
        <>
          <div className={styles.phoneSpark} data-testid="research-sparkline" role="img" aria-busy={closes === undefined || undefined}
            aria-label={pct == null ? `${sym} price line` : `${sym}, ${picked.name}: ${pct >= 0 ? 'up' : 'down'} ${formatPercent(Math.abs(pct), { decimals: 1 })}`}>
            {hasLine && <Sparkline values={shown} width="100%" height={64} />}
          </div>
          <div className={styles.phoneRanges} role="group" aria-label="Range">
            {SPARK_RANGES.map((r) => (
              <button key={r.key} type="button" className={`${styles.phoneRange} ${r.key === range ? styles.phoneRangeOn : ''}`}
                aria-pressed={r.key === range} onClick={() => setRange(r.key)}>{r.key}</button>
            ))}
            {pct != null && (
              <span className={`${styles.phoneRangePct} ${pct >= 0 ? styles.up : styles.down}`} data-testid="research-range-change">
                {formatPercent(pct, { decimals: 1, signed: true })}
              </span>
            )}
          </div>
        </>
      )}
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
