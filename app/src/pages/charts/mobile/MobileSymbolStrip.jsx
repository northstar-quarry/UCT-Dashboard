import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { EDGE_GUARD_PX } from '../../../components/mobile/useLongPress'
import CompanyLogo from '../../../components/CompanyLogo'
import UIcon from '../../../components/ui/UIcon'
import useTickerMeta from '../../../hooks/useTickerMeta'
import useRealtimePrices from '../../../hooks/useRealtimePrices'
import useBreadthSymbols from '../../../hooks/useBreadthSymbols'
import useMarketOpen from '../../../hooks/useMarketOpen'
import { quoteSessionLine } from '../../../lib/quoteSession'
import { useOpenMoreSheet } from '../../../components/mobile/MoreSheetContext'
import { tfLabel } from '../../../components/chart/timeframes'
import { COINGECKO_CREDIT, lastTradedText, pairPriceDigits, useCryptoPair, useCryptoQuote } from '../../../lib/cryptoPairs'
import { quoteMove, quotePrice } from '../../../lib/presentation/quoteFormat'
import { scrubQuote } from './scrubReadout'
import ScrubAnnouncer from '../../../components/chart/ScrubAnnouncer'
import styles from './MobileCharts.module.css'

const NO_SCRUB = { subscribe: () => () => {}, get: () => null }

// Every number here comes from lib/presentation/quoteFormat, the one formatter every phone screen writes a quote with:
// "1,234.56" / "0.0045", "+1.23 (+0.45%)", the true minus sign, and grey (never green) for a move that rounds to 0.
const fmtPrice = (p, opts) => quotePrice(p, opts)
const CHG_TONE = { up: styles.chgUp, down: styles.chgDown, flat: styles.chgFlat, none: styles.chgFlat }

// While the market is not open the big line is the last regular close with the change that belongs to it, as the
// Watchlist's RTH view has it (pages/Watchlists.jsx sessionQuote). The row's own `price` cannot be that line: the live
// stream lays the last after-hours trade over it and leaves the day's change alone (lib/liveQuoteMerge.js), and until
// 2027-01-01 this header showed the one beside the other.
//   the day has closed: its close (`rth_close`; on a weekend, a holiday and after an early close the row names it
//     `day_close` only) against the close before it;
//   it has none yet (before the open, when the vendor's day already carries pre-market trades, or once the vendor has
//     begun its next day): the previous close, with that session's own change;
//   no close known: the price without a change, never beside another price's.
const known = (v) => (Number.isFinite(v) && v !== 0 ? v : null)   // (the server writes 0 for a close it does not have)
function atTheClose(q, isPremarket) {
  const pre = q.market_session === 'pre_market'   // (such a row's `rth_close` is the previous close)
  const own = pre ? (isPremarket ? null : known(q.day_close)) : known(q.rth_close) ?? known(q.day_close)
  const prev = known(q.prev_close)
  if (own == null) return prev == null ? { price: q.price } : { price: prev, change: q.prev_change, change_pct: q.prev_change_pct }
  return prev == null ? { price: own } : { price: own, change: own - prev, change_pct: ((own - prev) / Math.abs(prev)) * 100 }
}

/* The tappable identity row above the phone chart: logo + ticker + company name
 * on the left, live price + day % on the right. The WHOLE strip is one button —
 * on a phone the symbol is the search door, TradingView-style, so the target is
 * the full row rather than a 60px badge.
 *
 * Synthetic pseudo-tickers (theme "$IDX:" indexes, UCT breadth symbols) have no
 * live feed and no company logo — the strip shows their curated name and skips
 * the quote subscription entirely (mirrors ChartPane's wantsQuote gate).
 *
 * The TIMEFRAME pill lives at the strip's far right (owner call, 2026-09-11):
 * it used to lead the bottom toolbar, and the owner wants that thumb-zone row
 * for shortcut tools instead. `tf`/`onOpenTf` are optional so the strip still
 * renders without them (tests, or a surface with no timeframe door).
 */
// A horizontal flick across the strip steps through the active watchlist (Lane Y5 / X9; TradingView phone):
// left = next symbol, right = previous. At least SWIPE_MIN_PX across, mostly sideways, within SWIPE_MAX_MS, and
// never from the screen's left-edge strip (the iOS back-swipe owns it). A swipe never also opens the search.
export const SWIPE_MIN_PX = 48
export const SWIPE_MAX_MS = 700

// `scrubStore` (scrubReadout.createScrubStore): while a hold scrubs the chart, the strip shows the bar under the finger
// (its close, the change from the first bar on screen, its date and time) in place of the live quote, Robinhood's
// header behaviour; it returns to the live quote when the finger lifts.
// `appMenu={false}`: a chart on a page that keeps its own bars (a Journal board) has the app's menu there already.
export default function MobileSymbolStrip({ sym, onOpenSearch, tf = null, onOpenTf = null, onSwipe = null, scrubStore = null, appMenu = true }) {
  const scrubSrc = scrubStore || NO_SCRUB
  const scrubBar = useSyncExternalStore(scrubSrc.subscribe, scrubSrc.get, scrubSrc.get)
  const scrub = useMemo(() => scrubQuote(scrubBar), [scrubBar])
  const swipeRef = useRef(null)
  const swallowClickRef = useRef(false)
  const onSwipeDown = useCallback((e) => {
    swallowClickRef.current = false
    if (e.pointerType === 'mouse' || !(e.clientX >= EDGE_GUARD_PX)) { swipeRef.current = null; return }
    swipeRef.current = { x: e.clientX, y: e.clientY, t: performance.now() }
  }, [])
  const onSwipeUp = useCallback((e) => {
    const s = swipeRef.current
    swipeRef.current = null
    if (!s || !onSwipe) return
    const dx = e.clientX - s.x
    const dy = e.clientY - s.y
    if (Math.abs(dx) >= SWIPE_MIN_PX && Math.abs(dx) > 1.5 * Math.abs(dy) && performance.now() - s.t <= SWIPE_MAX_MS) {
      swallowClickRef.current = true
      onSwipe(dx < 0 ? 1 : -1)
    }
  }, [onSwipe])
  const onSwipeCancel = useCallback(() => { swipeRef.current = null }, [])
  const onSwipeClickCapture = useCallback((e) => {
    if (!swallowClickRef.current) return
    swallowClickRef.current = false
    e.preventDefault()
    e.stopPropagation()
  }, [])
  // The app-menu door on the chart screen. The top bar (and its hamburger)
  // hides itself while the chart shell is mounted, and the bottom tab bar is
  // gone app-wide — so this top-left button is how a member LEAVES /charts.
  // Same MoreSheet as the hamburger everywhere else; null outside Layout
  // (tests) hides the trigger rather than rendering a dead door.
  const moreSheet = useOpenMoreSheet()
  const openMoreSheet = appMenu ? moreSheet : null
  const breadth = useBreadthSymbols()
  const isThemeIdx = typeof sym === 'string' && sym.startsWith('$IDX:')
  const breadthRec = breadth?.get?.(sym)
  const synthetic = isThemeIdx || !!breadthRec

  const meta = useTickerMeta(synthetic ? null : sym)
  // A coin's name and price are its own quote's, the one its candle follows (the list row rounds a $2 coin to cents).
  const pair = useCryptoPair(synthetic ? null : sym)
  const { quote: pairQuote } = useCryptoQuote(sym, !!pair)
  const { prices } = useRealtimePrices(synthetic || pair ? [] : [sym])
  const q = pair ? pairQuote : prices?.[sym]
  // Outside the regular session: the session's name, and in pre-market / after hours / overnight its own price and
  // change as a quieter line under the regular quote (lib/quoteSession.js). Never the chart's hidden LIVE/STALE pill.
  const market = useMarketOpen()
  const session = synthetic ? null : quoteSessionLine(q, market, sym)
  const main = session && q && !pair ? atTheClose(q, market.isPremarket) : q

  const displaySym = useMemo(() => {
    if (isThemeIdx) {
      return sym.replace(/^\$IDX:/, '').replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    }
    return sym
  }, [sym, isThemeIdx])

  const credited = !!pair && q?.source === 'CoinGecko'
  const name = isThemeIdx ? 'Theme Index' : breadthRec ? breadthRec.name
    // (a long name is cut so the credit after it always fits its two lines)
    : pair ? (credited ? `${pair.name.length > 16 ? `${pair.name.slice(0, 15).trim()}…` : pair.name} · ${COINGECKO_CREDIT}` : pair.name)
    : (meta?.name || '')

  const price = Number.isFinite(main?.price) ? main.price : null
  const chg = Number.isFinite(main?.change_pct) ? main.change_pct : null
  const chgAbs = Number.isFinite(main?.change) ? main.change : null
  const move = chg != null ? quoteMove({ change: chgAbs, pct: chg, price }) : null
  const scrubMove = scrub && scrub.changePct != null
    ? quoteMove({ change: scrub.change, pct: scrub.changePct, price: scrub.price }) : null
  const sessionMove = session && session.changePct != null
    ? quoteMove({ change: session.change, pct: session.changePct, price: session.price }) : null

  // Tick flash: the price takes the tick's direction color for a beat, then
  // fades back. Pure CSS animation on a per-tick `key` (the keyframes omit the
  // `to` frame, so the browser animates back to the base color — no JS timer),
  // with the direction derived by RENDER-TIME state adjustment (the repo's
  // set-state-in-effect-free pattern, same as the shell's tap-to-chart rule).
  // A symbol switch resets clean: the new symbol's first quote is not a tick.
  const [tick, setTick] = useState({ sym, price: null, dir: null, seq: 0 })
  if (tick.sym !== sym || tick.price !== price) {
    const isTick = tick.sym === sym && price != null && tick.price != null && price !== tick.price
    setTick({
      sym,
      price,
      dir: isTick ? (price > tick.price ? 'up' : 'down') : null,
      seq: tick.seq + 1,
    })
  }

  return (
    <div className={styles.symStrip}
      onPointerDown={onSwipe ? onSwipeDown : undefined} onPointerUp={onSwipe ? onSwipeUp : undefined}
      onPointerCancel={onSwipe ? onSwipeCancel : undefined} onClickCapture={onSwipe ? onSwipeClickCapture : undefined}
      data-swipe-strip={onSwipe ? '' : undefined}
      style={onSwipe ? { touchAction: 'pan-y' } : undefined}>
      {openMoreSheet && (
        <button
          type="button"
          className={styles.stripMenuBtn}
          onClick={openMoreSheet}
          aria-label="Menu"
          aria-haspopup="dialog"
        >
          <UIcon name="menu" size={19} gold={false} />
        </button>
      )}
      <button
        type="button"
        className={styles.symBtn}
        onClick={onOpenSearch}
        aria-label={`Change symbol — showing ${displaySym}`}
      >
        {!synthetic && (
          <span className={styles.symLogo}>
            <CompanyLogo sym={sym} size={26} round />
          </span>
        )}
        <span className={styles.symMain}>
          <span className={styles.symRow}>
            <span className={styles.symTicker}>{displaySym}</span>
            <span className={styles.symCaret} aria-hidden="true">
              <UIcon name="chevronDown" size={13} gold={false} />
            </span>
          </span>
          {scrub ? <span className={`${styles.symName} ${styles.scrubTime}`} data-testid="scrub-time">{scrub.label}</span>
            : name ? <span className={credited ? `${styles.symName} ${styles.symNameCredit}` : styles.symName}>{name}</span> : null}
        </span>
      </button>
      {scrub ? (
        <div className={`${styles.quote} ${styles.quoteScrub}`} aria-live="off" data-testid="scrub-quote">
          <span className={styles.price}>{fmtPrice(scrub.price)}</span>
          {scrubMove && <span className={`${styles.chg} ${CHG_TONE[scrubMove.tone]}`}>{scrubMove.text}</span>}
        </div>
      ) : price != null && (
        <div className={`${styles.quote} ${session ? styles.quoteSession : ''}`} aria-live="off">
          <span
            key={tick.dir ? tick.seq : 'static'}
            className={`${styles.price} ${tick.dir === 'up' ? styles.priceFlashUp : tick.dir === 'down' ? styles.priceFlashDown : ''}`}
          >{fmtPrice(price, pair ? { decimals: pairPriceDigits(sym, price) } : undefined)}</span>
          {move && <span className={`${styles.chg} ${CHG_TONE[move.tone]}`}>{move.text}</span>}
          {pair && q?.old && <span className={`${styles.chg} ${styles.chgFlat}`} data-testid="last-traded">{lastTradedText(q.as_of)}</span>}
          {session && (
            <span className={styles.sessLine} data-testid="quote-session" data-session={session.key}>
              <span className={styles.sessLabel}>{session.label}</span>
              {session.price != null && <span className={styles.sessPrice}>{fmtPrice(session.price)}</span>}
              {sessionMove && <span className={CHG_TONE[sessionMove.tone]}>{sessionMove.text}</span>}
            </span>
          )}
        </div>
      )}
      {scrubStore && <ScrubAnnouncer store={scrubStore} />}
      {tf != null && onOpenTf && (
        <button
          type="button"
          className={styles.stripTf}
          onClick={onOpenTf}
          aria-label={`Timeframe — ${tfLabel(tf)}`}
          aria-haspopup="dialog"
        >
          {tfLabel(tf)}
        </button>
      )}
    </div>
  )
}
