import { memo } from 'react'
import useHeaderQuote from '../../../hooks/useHeaderQuote'
import useRealtimeBarPrices, { pickFreshPrice } from '../../../hooks/useRealtimeBarPrices'
import { useWorkspace } from '../WorkspaceContext'
import styles from '../ChartsWorkspace.module.css'
import FixedFigures, { SizerText } from './FixedFigures'
import { rememberedShape, stickyShape } from './fixedFiguresShape'
import { isRatioSymbol } from '../../../lib/ratioSymbol'
import { pairPriceDigits } from '../../../lib/cryptoPairs'
import { sessionState } from '../../../lib/marketClock/marketClock'

/**
 * Live day gain ($ + %) shown big beside the ticker, split into TWO readouts:
 *
 *  1. The main "regular-hours" number. Pre-market → the PREVIOUS completed regular
 *     session's change (today's session hasn't happened). Once the 9:30 bell rings
 *     → today's LIVE regular change. After the 4pm close → today's regular change,
 *     now frozen (the feed's change_pct already reflects that). So it always
 *     represents whole regular sessions, never a pre/post move.
 *  2. A shaded EXTENDED-HOURS box (pre/post only) — the move from the reference
 *     regular close: pre-market vs yesterday's close, after-hours vs today's 4pm
 *     close. Hidden entirely during regular hours.
 *
 * ISOLATED on purpose: this owns the per-tick price hooks so its frequent re-renders
 * stay contained here and never re-render its parent (ChartWidget) or the heavy
 * StockChart sibling. Keep this a leaf.
 *
 * `data-day-gain` names each number's direction so a surface whose header is an APP surface
 * (the Ticker Hub sheet) can colour it with the text inks instead of the chart colours
 * (ChartsWorkspace.module.css, `data-ticker-hub-chart`). Elsewhere it changes nothing.
 */
// splitPct (the /charts integrated header only): render the % half in its own spans so the
// header can drop the brackets and dim it. Off = the original single-text markup.
// `now` (tests only): the market clock's time, a function
function ChartDayGain({ sym, upOverride = null, downOverride = null, splitPct = false, now = null }) {
  const { chartsTheme } = useWorkspace()
  // User-chosen up/down colors (Chart Settings → Header); each falls back to the
  // theme's built-in green/red when unset.
  const upColor = upOverride || (chartsTheme === 'sunrise' ? '#0a5c22' : '#1ae51a')
  const downColor = downOverride || (chartsTheme === 'sunrise' ? '#7d1620' : '#ff3b47')
  const quote = useHeaderQuote(sym)   // (rendered again only when THIS symbol's quote moves: hooks/useHeaderQuote.js)
  const barHdr = useRealtimeBarPrices(sym && !isRatioSymbol(sym) ? [sym] : [])   // (a ratio: its quote carries its legs' prints)
  const q = quote || {}
  const extSession = q.ext_session || null   // 'pre_market' | 'post_market' | null
  const isPre = extSession === 'pre_market'
  const isPost = extSession === 'post_market'
  const prevClose = q.prev_close ?? null   // yesterday's regular close
  const dayClose = q.day_close ?? null     // today's regular (4pm) close, null pre-market
  // freshest-wins across the two feeds so a gap in either never freezes the gain
  const livePx = pickFreshPrice(barHdr[sym], q)

  // ── Regular-hours readout (the original number) ──
  // The regular number must stay FROZEN at the last completed regular session's
  // change and never move with pre/post trading — only the shaded ext box does.
  //   • Pre-market: once Massive's `day` aggregate rolls to the new date, its
  //     change_pct tracks the LIVE pre-market move (QQQ read +0.93% pre-open). The
  //     honest last-session number is `prev_change_pct` (prevDay close vs the close
  //     before it), so pre-market uses that.
  //   • Post-market / overnight: the session hasn't rolled, so change_pct still IS
  //     the just-closed regular session's change — use it (and it updates live in
  //     RTH). This is NOT the (live − prevClose) subtraction that reads 0.00% after
  //     hours; change_pct is the server-computed day-close-vs-prev-close move.
  let regAbs = null, regPct = null
  if (isPre && q.prev_change_pct != null && Number.isFinite(q.prev_change_pct)) {
    regPct = q.prev_change_pct
    regAbs = (q.prev_change != null && Number.isFinite(q.prev_change)) ? q.prev_change
      : (prevClose != null && prevClose !== 0 ? (prevClose * regPct) / 100 : null)
  } else if (q.change_pct != null && Number.isFinite(q.change_pct)) {
    regPct = q.change_pct
    regAbs = (q.change != null && Number.isFinite(q.change)) ? q.change
      : (prevClose != null && prevClose !== 0 ? (prevClose * regPct) / 100 : null)
  } else if (livePx != null && prevClose != null && prevClose !== 0) {
    regAbs = livePx - prevClose
    regPct = (regAbs / prevClose) * 100
  }

  // ── Extended-hours readout (shaded box) — pre/post only ──
  // Move from the reference regular close, using the freshest live ext price (the
  // Massive bar tick the candle rides), falling back to the feed's ext_price.
  let extAbs = null, extPct = null, extLabel = null
  if (isPre || isPost) {
    const ref = isPre ? prevClose : dayClose
    const extPx = pickFreshPrice(barHdr[sym], { price: q.ext_price })
    if (ref != null && ref > 0 && extPx != null && extPx > 0) {
      extAbs = extPx - ref
      extPct = (extAbs / ref) * 100
      extLabel = isPre ? 'Pre' : q.overnight ? 'Overnight' : 'Post'   // `overnight`: an overnight-session print (live_prices)
    }
  }

  const digits = pairPriceDigits(sym, q.price)   // (cents, but QQQ/SPY near 0.93 moves in its fourth decimal and a small coin far below a cent)
  const hasReg = regAbs != null && regPct != null
  const hasExt = extAbs != null && extPct != null
  const regUp = (regPct ?? 0) >= 0
  const extUp = (extPct ?? 0) >= 0
  // ⭐ (2026-11-29, zero shifts) THE REGULAR NUMBER'S WIDTH IS RESERVED. Tabular figures alone keep a digit's width, not the
  // readout's: a sign flip, a wider magnitude, or the quote ARRIVING after the paint moved everything after it in the row
  // (the timeframe strip, the stats: rig 46308953737). So the readout always lays out at least as wide as its widest
  // like-shaped value (`fixedFigures`: '+', every digit 0), sticky per symbol and remembered on the device.
  const regText = (a, p, up) => (splitPct
    ? <>{up ? '+' : ''}{a}<span data-dg-pct=""> <span data-dg-paren="">(</span>{up ? '+' : ''}{p}%<span data-dg-paren="">)</span></span></>
    : <>{up ? '+' : ''}{a} ({up ? '+' : ''}{p}%)</>)
  // the sizer in the same markup, but drawn from attributes (SizerText): no text of its own in the readout
  const sizerOf = (a, p) => (splitPct
    ? <><SizerText t={`+${a}`} /><span data-dg-pct=""><SizerText t={`(+${p}%)`} /></span></>
    : <SizerText t={`+${a} (+${p}%)`} />)
  // ⭐ (2026-11-29, reserve-for-fit; the lead, rig 46316744763) BEFORE A QUOTE, ITS ROOM IS LAID OUT, empty and hidden, at
  // the shape this symbol's readout last had on this device (`rememberedShape`, '0.00' the first time): the one-row
  // header decides its fit with it before the paint, and the quote landing in the same shape changes nothing. A quote
  // that never comes leaves the room empty, which is not a jump. The extended-hours pill is reserved the same way
  // whenever the MARKET CLOCK says pre- or post-market (its quote can come later than the regular one).
  // ⛔ (review of #3327) the UNION of the quote's session and the MARKET CLOCK: a hand-over from one to the other flipped
  // the room at 09:30 and 16:00 whenever the feed lagged the clock. The room goes only when BOTH say regular / closed.
  let clockSession = null
  try { clockSession = sessionState(now ? now() : new Date()).session } catch { clockSession = null }
  const clockExt = clockSession === 'pre' || clockSession === 'post'
  const extExpected = isPre || isPost || clockExt
  const clock = isPre ? 'pre' : isPost ? 'post' : clockSession
  const regSizer = hasReg
    ? sizerOf(stickyShape(`${sym}|abs`, regAbs), stickyShape(`${sym}|pct`, regPct))
    : sizerOf(rememberedShape(`${sym}|abs`), rememberedShape(`${sym}|pct`))
  const extA = hasExt ? stickyShape(`${sym}|extAbs`, extAbs) : rememberedShape(`${sym}|extAbs`)
  const extP = hasExt ? stickyShape(`${sym}|extPct`, extPct) : rememberedShape(`${sym}|extPct`)
  const extSizer = <SizerText t={`+${extA} (+${extP}%)`} />
  return (
    <span className={styles.chartDayGainWrap}>
      {hasReg ? (
        <span className={styles.chartDayGain} data-day-gain={regUp ? 'up' : 'down'} style={{ color: regUp ? upColor : downColor }}>
          <FixedFigures sizer={regSizer}>{regText(regAbs.toFixed(digits), regPct.toFixed(2), regUp)}</FixedFigures>
        </span>
      ) : (
        <span className={styles.chartDayGain} data-day-gain-pending="" aria-hidden="true">
          <FixedFigures sizer={regSizer}>{null}</FixedFigures>
        </span>
      )}
      {hasExt && (
        <span className={styles.chartDayGainExt} data-day-gain={extUp ? 'up' : 'down'} style={{ color: extUp ? upColor : downColor }}>
          <span className={styles.chartDayGainExtLabel}>{extLabel}</span>
          <FixedFigures sizer={extSizer}>
            {extUp ? '+' : ''}{extAbs.toFixed(digits)} ({extUp ? '+' : ''}{extPct.toFixed(2)}%)
          </FixedFigures>
        </span>
      )}
      {!hasExt && extExpected && (
        // the pill's room, hidden whole (its shaded box too): laid out, never seen until its quote fills it
        <span className={styles.chartDayGainExt} data-day-gain-pending="" aria-hidden="true" style={{ visibility: 'hidden' }}>
          <span className={styles.chartDayGainExtLabel}>{clock === 'pre' ? 'Pre' : 'Post'}</span>
          <FixedFigures sizer={extSizer}>{null}</FixedFigures>
        </span>
      )}
    </span>
  )
}

// ⚡ (2026-12-13, the flip's renders: 1.1 ms of an arrow flip at 4x CPU) A LEAF THAT RENDERS FOR ITS OWN INPUTS. Its props are
// primitives (the symbol, two colours, a flag); its numbers come from its own price hooks, which render it on every tick
// (and so read the market clock again). The header row it sits in renders on a flip, a fit step or a state change of
// the pane, none of which changes a number here.
export default memo(ChartDayGain)
