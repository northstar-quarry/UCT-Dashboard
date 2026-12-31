/* The stock page (top-tier audit #13): the ticker hub as one scrolling page, Robinhood's order.
 *
 *   quote (TickerHubSheet, eager, unchanged) -> session line + chart + range tabs (StockChartBlock)
 *   -> the hub's actions (TickerHubSheet) -> key stats, About, Earnings, News (StockSections), and "Your context"
 *   (StockContext.jsx: at the top when already known, else last)
 *
 * ⛔ This module is LAZY (TickerHubSheet loads it with the chart it already loaded lazily): TickerHubSheet sits in the
 * eager entry chunk through Layout, so nothing here may join every page's first open. Its fallbacks reserve the block's
 * own height, so the hub's action row never moves when this lands.
 *
 * Nothing here is new data: the chart is ChartPane (the /charts chart), the range tabs are components/chart/rangeTabs.js
 * (Lane C's table, the phone chart's own), the session line is lib/quoteSession.js (the quote header's line, audit #8),
 * the stats are stockPageModel.js over keys the Company panel already reads, and About / Earnings / News are the Company
 * panel's own Dock panels (pages/charts/widgets), the same ones MobileCompanySheet renders.
 */
import { useCallback, useRef, useState } from 'react'
import ChartPane from '../chart/pane/ChartPane'
import { RANGE_TABS, activeRange, loadStockPageRange, planRange, saveStockPageRange, rangeTf } from '../chart/rangeTabs'
import { quoteSessionLine } from '../../lib/quoteSession'
import useMarketOpen from '../../hooks/useMarketOpen'
import useMobileSWR from '../../hooks/useMobileSWR'
import jsonFetcher from '../../utils/jsonFetcher'
import ErrorBoundary from '../ErrorBoundary'
import NativeShareButton from '../NativeShareButton'
import CoinGeckoCredit, { isCoinGeckoSource } from '../attribution/CoinGeckoCredit'
import { HUB_HOME, HUB_PARAM } from '../../lib/hubLink'
import haptics from './haptics'
import LockScreenWatchRow from '../../pages/charts/mobile/LockScreenWatchRow'
import DockEarnings from '../../pages/charts/widgets/DockEarnings'
import DockNews from '../../pages/charts/widgets/DockNews'
import dock from '../../pages/charts/widgets/ChartDetailDock.module.css'
import { quoteMove } from '../../lib/presentation/quoteFormat'
import { FUND_KEY, FULL_KEY, fmtPrice, keyStats } from './stockPageModel'
import StockContext, { useContextKnown } from './StockContext'
import styles from './StockPage.module.css'

// The same reads DockProfile makes, so the cache entries are shared (one fetch per symbol, whichever opens first).
const FUND_OPTS = { refreshInterval: 600000, dedupingInterval: 60000, revalidateOnFocus: false }
const FULL_OPTS = { refreshInterval: 0, dedupingInterval: 300000, revalidateOnFocus: false }

// The day's move reads as one line from the shared quote formatter; its colour follows the same rounding (an
// unchanged session is grey, never green).
const TONE_CLASS = { up: styles.up, down: styles.down, flat: styles.flat, none: '' }

/** Pre-market / After hours / Overnight / Market closed, with that session's own print when it has one. The slot is
 *  always laid out (one line), so the chart under it never moves when the market clock or the price lands.
 *  (2026-12-30) A coin has no session, so its line is free: it carries the credit CoinGecko's plan wants visible beside
 *  its price (the hub's quote is right above it), in the same one line. Any other price: unchanged. */
export function SessionLine({ sym, row }) {
  const market = useMarketOpen()
  const line = quoteSessionLine(row, market, sym)
  const move = line && line.change != null && line.changePct != null
    ? quoteMove({ change: line.change, pct: line.changePct, price: line.price }) : null
  return (
    <div className={styles.session} data-stock-session={line?.key || 'regular'}>
      {line ? (
        <>
          <span className={styles.sessionLabel}>{line.label}</span>
          {line.price != null && <span className={styles.sessionPrice}>{fmtPrice(line.price)}</span>}
          {move && <span className={TONE_CLASS[move.tone]}>{move.text}</span>}
        </>
      ) : !isCoinGeckoSource(row?.source) && <span aria-hidden="true">{' '}</span>}
      <CoinGeckoCredit source={row?.source} className={styles.sessionCredit} />
    </div>
  )
}

/** The range row under the chart: 1D 1W 1M 3M YTD 1Y 5Y All. A 44 px target each; the active tab is the last range
 *  picked, lit only while the chart is on that range's interval (rangeTabs.activeRange). */
export function RangeTabs({ active, onPick }) {
  return (
    <div className={styles.ranges} role="tablist" aria-label="Chart range" data-testid="stock-range-tabs">
      {RANGE_TABS.map((r) => (
        <button
          key={r.key}
          type="button"
          role="tab"
          aria-selected={active === r.key}
          aria-label={r.name}
          className={`${styles.range} ${active === r.key ? styles.rangeOn : ''}`}
          onClick={() => { haptics.tap(); onPick(r.key) }}
        >
          {r.label}
        </button>
      ))}
    </div>
  )
}

/** Session line, the chart and its range tabs. A range tab frames its window on the interval already drawn at once, or
 *  on the switch to its interval, the phone chart's own path (MobileChartsApp pickRange): never a default frame first
 *  and the range after it.
 *  Lane R1 #3: the last range picked is remembered on this device (`STOCK_PAGE_RANGE_KEY`, the phone chart's own
 *  loadRange/saveRange, under the stock page's own key), and the page opens on it: that range's interval from the
 *  FIRST paint (read before mount, never a daily chart first), with its tab lit, exactly as the phone chart opens on
 *  its remembered range. Nothing remembered = the daily chart with no range lit, as before. */
export function StockChartBlock({ sym, row, chartProps }) {
  const [rangeKey, setRangeKey] = useState(() => loadStockPageRange())
  const [tf, setTf] = useState(() => rangeTf(rangeKey) || 'D')
  const rangeFrameRef = useRef(null)
  const dateNavRef = useRef(null)
  const onDateNavApi = useCallback((api) => { dateNavRef.current = api }, [])
  const pickRange = (key) => {
    const plan = planRange(key, tf)
    if (!plan) return
    saveStockPageRange(plan.key)
    setRangeKey(plan.key)
    if (!plan.switchTf) {
      dateNavRef.current?.frameRange?.(plan.key)
      return
    }
    rangeFrameRef.current = { key: plan.key, tf: plan.tf, at: performance.now() }
    setTf(plan.tf)
  }
  return (
    <>
      <SessionLine sym={sym} row={row} />
      <div className={chartProps.wrapClassName} data-ticker-hub-chart="">
        <ChartPane
          sym={sym}
          tf={tf}
          onTfChange={setTf}
          stored={null}
          showTfBar={false}
          density="compact"
          stockChartProps={{ ...chartProps.stockChartProps, rangeFrameRef, onDateNavApi }}
        />
      </div>
      <RangeTabs active={activeRange(rangeKey, tf)} onPick={pickRange} />
    </>
  )
}

function About({ sym }) {
  const { data } = useMobileSWR(FULL_KEY(sym), jsonFetcher, FULL_OPTS)
  const [more, setMore] = useState(false)
  const about = typeof data?.about === 'string' ? data.about.trim() : ''
  const where = [data?.sector, data?.industry].filter((s) => typeof s === 'string' && s.trim()).join(' · ')
  return (
    <section className={styles.section} aria-labelledby="stock-about">
      <h3 id="stock-about" className={styles.h}>About</h3>
      {where && <div className={styles.where}>{where}</div>}
      {about ? (
        <>
          <p className={`${styles.about} ${more ? '' : styles.clamp}`}>{about}</p>
          {about.length > 240 && (
            <button type="button" className={styles.more} aria-expanded={more} onClick={() => setMore((m) => !m)}>
              {more ? 'Show less' : 'Show more'}
            </button>
          )}
        </>
      ) : <p className={styles.muted}>{data ? `No company description for ${sym}.` : ' '}</p>}
    </section>
  )
}

function Panel({ id, title, children }) {
  return (
    <section className={styles.section} aria-labelledby={`stock-${id}`}>
      <h3 id={`stock-${id}`} className={styles.h}>{title}</h3>
      <div className={`${dock.dockBody} ${styles.panel}`}>
        <ErrorBoundary fallback={<p className={styles.muted}>This section could not be displayed.</p>}>
          {children}
        </ErrorBoundary>
      </div>
    </section>
  )
}

/** Key stats, About, Earnings and News, plus the app-only actions (Share; Watch on Lock Screen inside the phone app). */
export function StockSections({ sym, row }) {
  const { data: fund } = useMobileSWR(FUND_KEY(sym), jsonFetcher, FUND_OPTS)
  const [sentiment, setSentiment] = useState('all')
  // "Your context" (StockContext.jsx): with the page, near the top, when this symbol's context is already known;
  // else LAST, so its arrival moves nothing above it. Decided once per symbol (the docked iPad panel swaps the symbol
  // under a mounted page: the new one decides afresh, set during render so nothing paints in the old place).
  const known = useContextKnown(sym)
  const [ctxPlace, setCtxPlace] = useState({ sym, top: known })
  if (ctxPlace.sym !== sym) setCtxPlace({ sym, top: known })
  const ctxTop = ctxPlace.sym === sym ? ctxPlace.top : known
  const stats = keyStats(row, fund)
  return (
    <div className={styles.sections} data-testid="stock-sections">
      {/* Drawn only inside the phone apps (it renders nothing without the `share` capability). The link is the hub's
          own: HUB_HOME + ?hub=SYM, the spelling a push and an email use (lib/hubLink.js, api/services/view_urls.py). */}
      <NativeShareButton title={sym} text={`${sym} on UCT Intelligence`}
        path={`${HUB_HOME}?${HUB_PARAM}=${encodeURIComponent(sym)}`} label={`Share ${sym}`} className={styles.shareBtn}
        testId="stock-share" />
      <LockScreenWatchRow sym={sym} />
      {ctxTop && <StockContext sym={sym} placement="top" />}
      <section className={styles.section} aria-labelledby="stock-stats">
        <h3 id="stock-stats" className={styles.h}>Key stats</h3>
        <dl className={styles.stats} data-testid="stock-key-stats">
          {stats.map((s) => (
            <div key={s.key} className={styles.stat} data-stat={s.key}>
              <dt>{s.label}</dt>
              <dd>{s.value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <About sym={sym} />
      <Panel id="earnings" title="Earnings"><DockEarnings sym={sym} /></Panel>
      <Panel id="news" title="News"><DockNews sym={sym} sentiment={sentiment} onSentiment={setSentiment} /></Panel>
      {!ctxTop && <StockContext sym={sym} placement="bottom" />}
    </div>
  )
}
