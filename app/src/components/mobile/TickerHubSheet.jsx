import { useEffect, useRef, useState, Suspense } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import useMediaQuery from '../../hooks/useMediaQuery'
import { MQ } from '../../styles/breakpoints'
import Sheet from './Sheet'
import { useTickerHub } from './TickerHubContext'
import { useFlagged } from '../../hooks/useFlagged'
import useLivePrices from '../../hooks/useLivePrices'
import useWatchlistAlerts from '../../hooks/useWatchlistAlerts'
import { alertRefusal } from '../../lib/priceAlert'
import { takeHubAlert } from '../../lib/hubLink'
import useFilingWatch from '../../hooks/useFilingWatch'
import useTickerTweets from '../../hooks/useTickerTweets'
import { showXPosts } from '../../lib/xPosts'
import CompassAssistButton from '../voice/CompassAssistButton'
import UIcon from '../ui/UIcon'
import haptics from './haptics'
import styles from './TickerHubSheet.module.css'
import Input from '../ui/Input'
import Select from '../ui/Select'
// (2026-11-29, first-open bytes) the compare picker is its own chunk, and its failed load never reloads the page
// (CompareSymbolSearchLazy.jsx / lazyDoor.jsx)
import CompareSymbolSearch from '../CompareSymbolSearchLazy'
import { lazyDoor, DoorBody, DoorBoundary } from '../lazyDoor'
import { announceUpdateRequired } from '../../lib/reloadGuard'
// The ticker's long-press menu (color tag, flag, add to list, alert, send to note), behind this sheet's visible ⋯ door.
import TickerActionsMenu, { useTickerActions } from '../TickerActions'
import MoreDoor from './MoreDoor'
import SendToPhone from '../SendToPhone'
// quoteCore, not quoteFormat: see quoteCore.js. (This sheet left the entry chunk 2026-12-26: TickerHubDoor.jsx.)
import { quoteChange, quotePercent, quotePrice, quoteTone } from '../../lib/presentation/quoteCore'

// The stock page (top-tier audit #13, StockPage.jsx): the session line + the SAME chart the /charts workspace renders
// (ChartPane) + its range tabs, and below the actions the key stats, About, Earnings and News. ONE lazy chunk, loaded
// with the chart exactly as the chart alone was, so none of it lands in this sheet's own chunk (TickerHubDoor.jsx). Both blocks come from the same module, so the second costs no second request.
const loadStockPage = () => import('./StockPage')
const HUB_TONE = { up: styles.up, down: styles.down, flat: styles.flat, none: styles.flat }
/** "+$1.23 (+0.45%)", or the percent alone when the row has no dollar change, or a no-break space for neither. */
function hubMove(row) {
  const pct = quotePercent(row?.change_pct, { absent: '' })
  const usd = quoteChange(row?.change, { price: row?.price, dollar: true, absent: '' })
  return pct ? (usd ? `${usd} (${pct})` : pct) : '\u00a0'
}
// ⛔ (iPad crash, 2026-12-27) DOORS, never a bare React.lazy. A deploy deletes the previous build's chunk files, so a member
// whose page loaded before it gets a rejected import the first time the hub asks for one of these (WebKit: "TypeError:
// Importing a module script failed."). A bare lazy rethrew that past the hub to the app's outermost boundary, OUTSIDE the
// shell: the whole page became "Something went wrong" with no tab bar (production report, /today, 2026-12-27 22:46Z,
// TickerHubSheet -> Lazy). Now a failed load stays inside its own block: a "Try again" there, the page and the hub keep
// working, and the update toast offers the reload that fetches the new build (lazyDoor.jsx: a door never reloads).
// Both stock-page blocks come from the same module, so the second still costs no second request.
const stockChartDoor = lazyDoor(() => loadStockPage().then((m) => ({ default: m.StockChartBlock })))
const stockSectionsDoor = lazyDoor(() => loadStockPage().then((m) => ({ default: m.StockSections })))
const fundamentalsDoor = lazyDoor(() => import('../FundamentalSnapshot'))

/** A block that could not load: says so where the block would be, and tries again on a press. Online, a chunk that
 *  will not load is almost always a build that moved on (a deploy), so the update toast is asked for too; offline it
 *  is the connection, and the press after it comes back loads the block. */
export function HubPartRetry({ retry, label, className }) {
  useEffect(() => {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) announceUpdateRequired()
  }, [])
  return (
    <div className={className || styles.partRetry} role="status">
      <span>{label} didn&apos;t load.</span>
      <button type="button" className={styles.partRetryBtn} onClick={retry}>Try again</button>
    </div>
  )
}

/** One lazily loaded block of the hub: its Suspense placeholder while it loads, `HubPartRetry` if the load failed. */
function HubPart({ door, placeholder, label, retryClassName, ...props }) {
  return (
    <DoorBoundary door={door} fallback={(retry) => <HubPartRetry retry={retry} label={label} className={retryClassName} />}>
      <Suspense fallback={placeholder}><DoorBody door={door} {...props} /></Suspense>
    </DoorBoundary>
  )
}

// What the hub's chart draws: `density="compact"` drops the meta row, session toggle and clock (the range tabs under
// it are the interval control now, so its own timeframe bar is off). `data-ticker-hub-chart` on the wrap scopes the
// hub-only chart rules (touch floors + the date-axis reserve in StockChart.module.css / ChartsWorkspace.module.css,
// the day-change text inks), like the TickerPopup's `data-ticker-popup-chart`.
const HUB_STOCK_CHART_PROPS = Object.freeze({
  // 240px, or the touch tier's taller box (TickerHubSheet.module.css): the 80px date-axis reserve under the 44px
  // A/L/% chips comes out of this height, and without the extra 52px the price pane is too short for the legend,
  // which then collapses to hover-only (measured, WebKit 390/834).
  height: 'var(--hub-chart-h, 240px)',
  showDrawingTools: false,
  hideReplay: true,
  hidePatterns: true,
  hideCompare: true,
  hideCountdown: true,
})

// Outer gate: only mount the body (and its data hooks) when a ticker is open,
// so live-price polling / flag state don't run app-wide while the hub is closed.
export default function TickerHubSheet() {
  const { sym, closeTicker } = useTickerHub()
  if (!sym) return null
  return <TickerHubBody sym={sym} onClose={closeTicker} />
}

function TickerHubBody({ sym, onClose }) {
  const navigate = useNavigate()
  // The iPad two-pane (lane R2): in a landscape tablet window the stock page docks on the right, beside the page that
  // opened it (Alerts, a list), instead of covering it; another row opens another stock in the same panel. Read in JS
  // because it decides modal vs modeless, and it follows the window: rotate, or resize a Split View, and the same
  // open page moves between the panel and the sheet with nothing reloaded.
  const docked = useMediaQuery(MQ.dockPane)
  // Docked, the page beside it stays live, so the member can leave it: a different page closes the panel (a sheet
  // covers the page, so it never sees this).
  const { pathname } = useLocation()
  const openedOn = useRef(pathname)
  useEffect(() => {
    if (docked && pathname !== openedOn.current) onClose()
  }, [docked, pathname, onClose])
  const { isFlagged, toggle } = useFlagged()
  const { prices } = useLivePrices([sym])
  const { createAlert, hasAlert } = useWatchlistAlerts()
  // S7 filing watch — a DIFFERENT, distinct capability from the price alert
  // above ("Alert" = above/below a price threshold). Never reuse that UI.
  const filingWatch = useFilingWatch()
  const filingWatchState = filingWatch.watchState(sym)
  const filingWatchBusy = filingWatchState === 'CREATING' || filingWatchState === 'SUSPENDING' || filingWatchState === 'LOADING'
  const onFilingWatch = () => {
    if (filingWatchBusy) return
    if (filingWatchState === 'ACTIVE') {
      const w = filingWatch.getWatch(sym)
      if (w) filingWatch.suspend(w.id, sym)
    } else {
      filingWatch.createOrReactivate(sym)
    }
  }
  const FILING_WATCH_TITLE = {
    NOT_WATCHING: `Notify me about new SEC filings for ${sym}`,
    ACTIVE: 'Watching SEC filings — tap to suspend',
    SUSPENDED: `Filing watch suspended — tap to reactivate`,
    CREATING: 'Setting up filing watch…',
    SUSPENDING: 'Suspending filing watch…',
    ERROR: 'Filing watch failed — tap to retry',
  }[filingWatchState] || 'Filing watch'
  const { data: tweets } = useTickerTweets(sym, { hours: 24 })

  const [alertOpen, setAlertOpen] = useState(false)
  const [alertRefused, setAlertRefused] = useState(null)
  const [alertDir, setAlertDir] = useState('above')
  const [alertPrice, setAlertPrice] = useState('')
  const [showFund, setShowFund] = useState(false)
  const [showCompare, setShowCompare] = useState(false)
  // A hold on any ticker opens its ticker-actions menu; a tap on a ticker opens this sheet, so this sheet carries that
  // menu's visible door (the SAME menu: TickerActionsMenu, opened through its own openMenu).
  const tickerActions = useTickerActions()
  // Docked, a second row swaps the stock under an open panel: what was open for the last one (its alert form, the
  // fundamentals, the compare picker) closes, as it would on a fresh open. Set during render, the React way to reset
  // state on a prop change, so nothing from the last stock paints for a frame.
  const [shownSym, setShownSym] = useState(sym)
  if (shownSym !== sym) {
    setShownSym(sym)
    setAlertOpen(false); setAlertRefused(null); setAlertPrice(''); setShowFund(false); setShowCompare(false)
  }

  const live = prices[sym] || prices[String(sym).toUpperCase()]
  const flagged = isFlagged(sym)

  // Lane SH: Siri / the Shortcuts app's "Set a price alert" opened this hub (lib/hubAlert.js): the form opens filled in,
  // and the member presses Set. An `auto` side waits for the live price (lib/hubLink.js takeHubAlert picks it).
  // The reader calls `open` (also later: for a hub already on this ticker, or an `auto` whose price never came);
  // the cleanup, called with no ticker, is this sheet going away.
  useEffect(() => {
    takeHubAlert(sym, live?.price, (a) => { setAlertPrice(a.price); setAlertDir(a.side); setAlertOpen(true) })
    return takeHubAlert
  }, [sym, live?.price])

  const go = (to) => { onClose(); navigate(to) }
  // Compare — same canonical route + picker as TickerPopup's own goToCompare
  // (~TickerPopup.jsx:91). `sym` reaching this sheet is already uppercased by
  // TickerHubContext.openTicker, so no second normalization here.
  const goToCompare = (comparator) => { onClose(); navigate(`/research/${sym}/compare/${comparator.toUpperCase()}`) }
  const openChart = () => {
    try { localStorage.setItem('charts_mobile_sym', sym) } catch { /* noop */ }
    go('/charts')
  }
  const submitAlert = async () => {
    const p = parseFloat(alertPrice)
    if (!p || p <= 0) return
    const refused = alertRefusal(await createAlert(sym, p, alertDir))
    setAlertRefused(refused)
    if (refused) return
    haptics.success()  // Lane AL (round 3, #3): a saved alert is felt, as in the phone alert sheet
    setAlertPrice('')
    setAlertOpen(false)
  }

  // inside the phone apps the block is not drawn and nothing is asked for (lib/xPosts.js)
  const topTweets = showXPosts() && Array.isArray(tweets) ? tweets.slice(0, 2) : []

  return (
    // `labelledByTitle`: the dialog is NAMED by its visible ticker heading (axe
    // aria-dialog-name; VoiceOver said only "dialog"). One value, not a copy.
    // `className`: the panel opens at its FULL height (TickerHubSheet.module.css `.panel`), so
    // content that lands late -- the "Why it's moving" tweets, or nothing at all -- fills or leaves
    // space inside it and never moves the sheet. Rail: `mobile/TickerHubSheet.stableHeight.test.jsx`.
    <Sheet open onClose={onClose} variant={docked ? 'docked' : 'bottom-sheet'} title={sym} labelledByTitle
      className={docked ? styles.panelDocked : styles.panel}>
      <div className={styles.body}>
        {/* The quote row is ALWAYS laid out. It used to mount only once the live price
            arrived, and that poll lands after the sheet is up (often after the chart), so
            the row appeared ~44px tall and pushed everything: WebKit, 834 touch, the sheet
            top jumped 465 -> 421; at 390 everything under it moved down 44px. Until the
            price lands it holds the SAME spans with a no-break space, so its height comes
            from the same type as the loaded row, not a measured number; hidden from AT,
            so nothing is announced for an empty row.
            Rail: `mobile/TickerHubSheet.quoteReserve.test.jsx`. */}
        <div className={styles.quote} data-hub-quote={live?.price != null ? 'live' : 'pending'}>
          {live?.price != null ? (
            <>
              {/* lib/presentation/quoteFormat: "$1,234.56" / "$0.0045" and the day's move, "+$1.23 (+0.45%)" (the
                  dollars at the price's own precision, Robinhood's line) / "0.00%" (grey), the same text every phone
                  screen writes for this quote. The change span is always laid out (an unknown change is blank, never a
                  green "+0.00%"; no dollar figure = the percent alone), so the row keeps one shape. */}
              <span className={styles.price}>{quotePrice(live.price, { dollar: true })}</span>
              <span className={HUB_TONE[quoteTone(live.change_pct)]}>{hubMove(live)}</span>
            </>
          ) : (
            <>
              <span className={styles.price} aria-hidden="true">{' '}</span>
              <span className={styles.up} aria-hidden="true">{' '}</span>
            </>
          )}
        </div>

        {/* Session line + chart + range tabs (StockPage.jsx StockChartBlock). Until the chunk lands, the fallback holds
            the block's own three heights (the session line, the chart box, the 44px tab row), so the action row under
            it never moves. Rail: `mobile/TickerHubSheet.stableHeight.test.jsx`. */}
        <HubPart door={stockChartDoor} label="The chart" sym={sym} row={live}
          chartProps={{ wrapClassName: styles.chartWrap, stockChartProps: HUB_STOCK_CHART_PROPS }}
          placeholder={(
            <>
              <div className={styles.sessionReserve} aria-hidden="true" />
              <div className={styles.chartWrap} data-ticker-hub-chart=""><div className={styles.chartLoading}>Loading chart…</div></div>
              <div className={styles.rangeReserve} aria-hidden="true" />
            </>
          )}
          retryClassName={`${styles.partRetry} ${styles.partRetryChart}`} />

        {/* Action row */}
        <div className={styles.actions}>
          <button type="button" className={styles.action} onClick={openChart}>
            <span className={styles.aicon} aria-hidden="true"><UIcon name="equity" size={14} /></span>Chart
          </button>
          <button
            type="button"
            className={`${styles.action} ${hasAlert(sym) ? styles.on : ''}`}
            onClick={() => setAlertOpen((o) => !o)}
            aria-expanded={alertOpen}
            // The gold "on" state (an alert exists) was class-only. This button
            // OPENS the form, it does not toggle the alert, so the state is not
            // aria-pressed: it is spoken in the name, which still starts with
            // the visible word. No alert = the name is the visible text.
            aria-label={hasAlert(sym) ? 'Alert, alert set' : undefined}
          >
            <span className={styles.aicon} aria-hidden="true"><UIcon name="bell" size={14} /></span>Alert
          </button>
          {/* Lane R1 #3: Add to list has its own button (it was only inside the ⋯ menu). It opens the SAME menu
              (TickerActionsMenu) already on its list picker, so the lists, New list and the cache writes are one. */}
          <button type="button" className={styles.action} data-testid="hub-add-to-list"
            onClick={(e) => tickerActions.openMenu(e, sym, { section: 'list' })}>
            <span className={styles.aicon} aria-hidden="true"><UIcon name="plus" size={14} /></span>Add to list
          </button>
          {/* Dark until S7_FILING_WATCH_ENABLED; gate owned by useFilingWatch. */}
          {filingWatch.enabled && (
          <button
            type="button"
            className={`${styles.action} ${filingWatchState === 'ACTIVE' ? styles.on : ''}`}
            onClick={onFilingWatch}
            disabled={filingWatchBusy}
            title={FILING_WATCH_TITLE}
            aria-label={FILING_WATCH_TITLE}
            aria-pressed={filingWatchState === 'ACTIVE'}
          >
            <span className={styles.aicon} aria-hidden="true"><UIcon name="document" size={14} /></span>Filings
          </button>
          )}
          <button
            type="button"
            className={`${styles.action} ${flagged ? styles.on : ''}`}
            onClick={() => toggle(sym)}
            aria-pressed={flagged}
          >
            <span className={styles.aicon} aria-hidden="true"><UIcon name="flag" size={14} /></span>Flag
          </button>
          <button type="button" className={styles.action} onClick={() => go('/journal')}>
            <span className={styles.aicon} aria-hidden="true"><UIcon name="journal" size={14} /></span>Journal
          </button>
          <button
            type="button"
            className={`${styles.action} ${showFund ? styles.on : ''}`}
            onClick={() => setShowFund((o) => !o)}
            aria-expanded={showFund}
          >
            <span className={styles.aicon} aria-hidden="true"><UIcon name="breadth" size={14} /></span>Funds
          </button>
          {/* Full Research / Ask AI — same canonical /research/:sym door as
              TickerPopup's desktop header actions, never a second AI surface. */}
          <button type="button" className={styles.action} onClick={() => go(`/research/${sym}`)}>
            <span className={styles.aicon} aria-hidden="true"><UIcon name="book" size={14} /></span>Research
          </button>
          <button type="button" className={styles.action} onClick={() => go(`/research/${sym}?section=ai`)}>
            <span className={styles.aicon} aria-hidden="true"><UIcon name="sparkle" size={14} /></span>Ask the UCT Agent
          </button>
          <button
            type="button"
            className={`${styles.action} ${showCompare ? styles.on : ''}`}
            onClick={() => setShowCompare((o) => !o)}
            aria-expanded={showCompare}
          >
            <span className={styles.aicon} aria-hidden="true"><UIcon name="columns" size={14} /></span>Compare
          </button>
          <MoreDoor className={styles.moreDoor} label={sym} onOpen={(e) => tickerActions.openMenu(e, sym)} />
          {/* Send to my phone (Lane P, X8): this hub on the member's own phone, one more action tile. LAST, so its
              arrival moves no other tile; it draws nothing on a phone or until a phone is connected. */}
          <SendToPhone ticker={sym} className={styles.action} iconClassName={styles.aicon} label="To my phone"
            ariaLabel={`Send ${sym} to my phone`} testId="hub-send-to-phone" />
        </div>
        {tickerActions.menu && <TickerActionsMenu menu={tickerActions.menu} onClose={tickerActions.closeMenu} />}

        {/* Inline compare picker — same "+ Compare" SymbolSearch usage as
            TickerPopup/TickerActions, toggled by the Compare action above. */}
        {showCompare && (
          <div className={styles.compareRow}>
            <CompareSymbolSearch sym={sym} onSymbolChange={goToCompare} />
          </div>
        )}

        {/* Fundamentals snapshot — lazy + fetch-gated on open */}
        {showFund && (
          <HubPart door={fundamentalsDoor} label="Fundamentals" sym={sym} enabled={showFund}
            placeholder={<div className={styles.chartLoading}>Loading fundamentals…</div>} />
        )}

        {/* Inline alert form */}
        {alertOpen && (
          <div className={styles.alertForm}>
            {/* no side yet ('': an `auto` request whose live price never came) offers "Side" until one is picked */}
            <Select aria-label="Alert direction" className={styles.alertSel} value={alertDir} onChange={(e) => setAlertDir(e.target.value)}
              options={[...alertDir ? [] : [{ value: '', label: 'Side' }], { value: 'above', label: 'Above' }, { value: 'below', label: 'Below' }]} />
            <Input aria-label="Alert price"
              className={styles.alertInput}
              type="number"
              inputMode="decimal"
              step="0.01"
              placeholder="$ price"
              value={alertPrice}
              onChange={(e) => setAlertPrice(e.target.value)}
            />
            <button
              type="button"
              className={styles.alertSet}
              disabled={!alertDir || !(parseFloat(alertPrice) > 0)}
              onClick={submitAlert}
            >Set</button>
          </div>
        )}
        {alertOpen && alertRefused && <div role="alert" className={styles.alertRefused}>{alertRefused}</div>}

        {/* Compass voice (real; self-hides if no VoiceProvider) */}
        <div className={styles.compassRow}>
          {/* ariaLabel = the visible words (WCAG 2.5.3 label in name); the
              default "Talk to Compass about chart of X" did not contain them. */}
          <CompassAssistButton className={styles.askCompass} pageHint={`chart of ${sym}`} label={<><UIcon name="compass" size={13} gold={false} style={{ verticalAlign: '-2px', marginRight: 5 }} />Ask Compass about {sym}</>} ariaLabel={`Ask Compass about ${sym}`} />
        </div>

        {/* Why it's moving — recent tweets */}
        {topTweets.length > 0 && (
          <div className={styles.why}>
            <div className={styles.whyHdr}>Why it's moving</div>
            {topTweets.map((t) => (
              <p key={t.id} className={styles.tweet}>{t.text}</p>
            ))}
          </div>
        )}

        {/* Key stats, About, Earnings, News + Share / Watch on Lock Screen in the phone app (StockPage.jsx). LAST, so
            whenever it lands it moves nothing above it. */}
        <HubPart door={stockSectionsDoor} label="Stats and news" placeholder={null} sym={sym} row={live} />
      </div>
    </Sheet>
  )
}
