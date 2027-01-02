/**
 * BrokerAccountHero — a broker account's value over time: an INTERACTIVE curve (drag or hover to scrub: the value, the
 * change and the date follow the finger), what the chosen period did, and the cash.
 *
 * Over the open positions it is the chart alone, unfolded from the account's value in the line of figures above it
 * (OpenBookStats.jsx), which says the value, today's dollars and the buying power. `full` (Today without boards) says those
 * here, with the open P&L and what is invested.
 *
 * Curve and period P&L come from the cash-flow-adjusted performance engine (/api/j2/broker/performance → equitySeries),
 * which prepends ESTIMATED history walked back through realized trades, so the curve is there from day one and converges to
 * the daily values as they come in. Today's curve is reconstructed from the holdings' own bars (useIntradayEquityCurve.js), and starts and
 * ends at the figures above it (lib/intradayEquity.js, lineOfTheDay).
 * The value itself, today and after hours are lib/accountHeadline.js. Renders null for an account kept by hand.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import { money, moneySigned, percent, effectiveBrokerCash, soldAndGone, soldFrom, todayReferenceFor } from '../../../lib/journal-2-0'
import useJ2BrokerPerformance from '../hooks/useJ2BrokerPerformance'
import useIntradayEquityCurve from '../hooks/useIntradayEquityCurve'
import useAnimatedNumber from '../../../hooks/useAnimatedNumber'
import useShownSession from '../../../hooks/useShownSession'
import { closeTime, isHalfDay, sessionAt } from '../../../lib/marketClock/sessionCalendar'
import { serverNow } from '../../../lib/serverClock'
import Waiting from '../board/Waiting'
import PrivacyToggle from '../../../components/a11y/PrivacyToggle'
import { accountHeadline, isBrokerAccount } from '../lib/accountHeadline'
import { bookOf, dayNotes, lineOfTheDay, madeAfter } from '../lib/intradayEquity'
import LoadFailed from './LoadFailed'
import styles from './BrokerAccountHero.module.css'

// The periods. 1D is an intraday reconstruction (bars); the rest come from the
// daily broker-performance equity series. `said` stands behind the change.
const RANGES = [
  { period: '1D', label: 'Today', said: 'Today' },
  { period: '1W', label: '1 week', said: 'in 1 week' },
  { period: '1M', label: '1 month', said: 'in 1 month' },
  { period: '3M', label: '3 months', said: 'in 3 months' },
  { period: 'YTD', label: 'This year', said: 'this year' },
  { period: '1Y', label: '1 year', said: 'in 1 year' },
  { period: 'ALL', label: 'All time', said: 'in all' },
]
const PERIODS = RANGES.map((r) => ({ value: r.period, label: r.label }))
const sentByBroker = (list) => list.filter((x) => x?.source === 'broker')
const signClass = (n) => (n > 0 ? styles.pos : n < 0 ? styles.neg : '')
const named = (list) => (list.length > 3 ? `${list.slice(0, 2).join(', ')} and ${list.length - 2} more` : list.join(', ').replace(/, ([^,]*)$/, ' and $1'))

/** Map a 0..1 pointer fraction across the chart to a clamped data index. */
export function indexFromFraction(frac, n) {
  if (!n || n < 1) return 0
  const i = Math.round(frac * (n - 1))
  return Math.max(0, Math.min(n - 1, i))
}

function fmtDate(iso) {
  if (!iso) return ''
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00`)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

// Label for a series point — intraday points carry `t` (unix seconds, shown as
// an ET clock time), daily points carry `date` (ISO).
function pointLabel(p) {
  if (!p) return ''
  if (typeof p.t === 'number') {
    return new Date(p.t * 1000).toLocaleTimeString('en-US', {
      timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit',
    })
  }
  return fmtDate(p.date)
}

export default function BrokerAccountHero({
  account, aggregates, liveSummary = null, isLive = false,
  positions = [], options = [], prices = {}, optionMarketValue = 0,      // `options`: the open ones
  // True when the book was composed from the BROKER's own marks (closed session: useBrokerMarkPreference).
  preferBrokerMarks = false,
  full = false,
  loading = false,          // the positions are still on their way
}) {
  const [range, setRange] = useState(RANGES[0]) // default 1D (Robinhood default)
  const [scrub, setScrub] = useState(null)       // hovered/dragged data index
  const wrapRef = useRef(null)

  const isIntraday = range.period === '1D'
  // The data hooks below are gated on it: an account kept by hand has nothing to ask for.
  const isBroker = isBrokerAccount(account)
  // Live-derived cash (stored cash carried forward over post-sync fills) —
  // every consumer below pairs cash with LIVE position values, so all of them
  // must use the same vintage-consistent figure.
  const brokerCash = effectiveBrokerCash(account)
  // This account's own daily values for the longer periods (never all brokers together: useAccountHeadline.js); for 1D we
  // reconstruct an intraday curve from each holding's bars (still fetch a light
  // perf window so endEquity/fallbacks stay available).
  const { data, isLoading: perfLoading, error: perfError, refresh: refreshPerf } = useJ2BrokerPerformance(
    isBroker ? account.id : null, isIntraday ? '1W' : range.period,
  )
  // The line is made of what the value and "Today" are made of: what the broker sent, not what was typed in beside it.
  const shares = sentByBroker(positions), contracts = sentByBroker(options), sold = soldAndGone(account?.closedInSession, positions)

  const todayIso = useShownSession()
  const headline = accountHeadline({ account, live: liveSummary, perfBase: data?.endEquity, positions, prices, optionMarketValue, todayIso, preferBrokerMarks })
  const headTarget = headline?.value == null ? null : Number(headline.value)
  // RH-style "slides, doesn't jump": ticks tween; scrubbing stays instant (the finger IS the animation).
  const animatedHead = useAnimatedNumber(headTarget)

  // The day's curve is held to the figures above it at both ends, so dragging along it can never say another "today", nor the
  // reconstructed −$17,774 level after the headline was corrected.
  const evening = headline?.after || null
  const clock = Math.floor(serverNow() / 60_000) * 60            // the minute, in epoch seconds
  const trading = sessionAt(clock * 1000) !== 'closed'
  // In the night before a session stocks trade too, and no bar tells of it: from 8 PM on the line goes on to what the account is worth now.
  const going = trading || (evening != null && sessionAt((clock + 8 * 3600) * 1000) !== 'closed')
  // From 13:00 to 16:00 on a half day nothing is called "after hours" yet and "Today" has those trades in it: the line goes on with them.
  const shortDayGoesOn = isHalfDay(todayIso) && trading && evening == null
  const close = (closeTime(todayIso)?.getTime() ?? Infinity) / 1000, bell = shortDayGoesOn ? Infinity : close
  const { series: intradaySeries, readAt = null, loading: intraLoading, failedSymbols = [], retry: retryToday } = useIntradayEquityCurve({
    account: account?.id ?? null, positions: shares, options: contracts, sold, prices, bell, evening: evening != null, enabled: isIntraday && isBroker,
  })
  const isLoading = isIntraday ? intraLoading : perfLoading
  // What the day had made by the close: beside an evening that is "Today" itself. Without one "Today" has in it what was sold or bought after the
  // bell. ⛔ (2027-01-02) On Saturday the line spread Friday evening's sale over the whole of Friday: +$223 at 9:30 where it was +$40.
  const late = evening || shortDayGoesOn || !headline || !liveSummary ? 0 : madeAfter(close, { positions: shares, sold, prices, session: todayIso, preferBroker: preferBrokerMarks })
  const atClose = evening && headline.today != null ? Number(headline.today) : late ? liveSummary.today - late : null
  // ⛔ (2027-01-01) A stock without a trade since the page was opened is valued at its close: the value lacks its evening, the figure beside it does
  // not. Held to the value, the line drew an evening of +$200 as a fall of $100.
  const ofValue = headline ? liveSummary?.today ?? null : null, made = evening && atClose != null ? atClose + Number(evening.dollar) : ofValue
  const worth = made == null || ofValue == null ? headTarget : headTarget + made - ofValue
  const dayKnown = headline?.today != null
  const ofOptions = liveSummary?.optionsToday ?? 0, firstFill = liveSummary?.optionsFrom ?? 0
  // Without a price and the close before it "Today" is $0.00, and that is no note of the day. In the background only the stream speaks, which
  // does not say that close.
  const known = !document.hidden && (shares.length
    ? shares.some((p) => Number.isFinite(prices?.[p.symbol]?.price) && Number.isFinite(todayReferenceFor(p, prices[p.symbol], todayIso)))
    : Boolean(sold?.some((c) => soldFrom(c, prices?.[c.symbol], todayIso) != null)))
  const [notes] = useState(dayNotes), ofEvening = evening ? Number(evening.dollar) : null, said = evening != null, ofLate = clock < bell ? null : late
  const notedOf = `${account?.id}|${todayIso}|${bookOf(shares, contracts, sold)}`
  useEffect(() => {
    if (isIntraday && trading && made != null && known) notes.put(notedOf, clock, { made, options: ofOptions, evening: ofEvening, late: ofLate })
  }, [notes, isIntraday, trading, made, known, ofOptions, ofEvening, ofLate, notedOf, clock])
  const series = useMemo(() => {
    if (!isIntraday) return data?.equitySeries || []
    if (!dayKnown) return []          // where it ends nobody knows
    const open = close - (isHalfDay(todayIso) ? 3.5 : 6.5) * 3600
    return lineOfTheDay(intradaySeries, {
      value: worth, made, options: ofOptions, optionsFrom: Math.max(open, firstFill), atClose, close: bell, now: going ? clock : null, readAt,
      seen: notes.seen(notedOf, said),
    })
  }, [isIntraday, dayKnown, data, intradaySeries, readAt, worth, made, ofOptions, firstFill, atClose, close, bell, todayIso, going, clock, notes, notedOf, said])

  const model = useMemo(() => {
    if (series.length < 2) return null
    const ys = series.map((p) => p.value)
    const min = Math.min(...ys)
    const max = Math.max(...ys)
    const span = max - min || 1
    const n = series.length
    const coords = series.map((p, i) => ({
      x: (i / (n - 1)) * 100,
      y: 100 - ((p.value - min) / span) * 100,
    }))
    const line = coords.map((c, i) => `${i ? 'L' : 'M'}${c.x.toFixed(2)} ${c.y.toFixed(2)}`).join(' ')
    const area = `${line} L100 100 L0 100 Z`
    // Robinhood line color: green if the window ended up, red if down.
    const up = series[n - 1].value >= series[0].value
    return { line, area, up, coords, baselineY: coords[0].y, estimated: series.some((p) => p.estimated) }
  }, [series])

  if (!headline) return null

  const marginUsed = brokerCash != null && brokerCash < 0 ? -brokerCash : 0
  const curveColor = model && !model.up ? 'var(--set-down)' : 'var(--set-up)'

  // Scrub state → what the headline shows.
  const scrubbing = scrub != null && model && series[scrub]
  const shownValue = scrubbing ? series[scrub].value : animatedHead

  // ONE change line that rebaselines to the selected range (Robinhood behavior):
  // 1D = today's move (prefer the live one), else the change over the window
  // (last − first of the series).
  const ofToday = isIntraday && headline.today != null
  const first = series[0]?.value
  const last = series[series.length - 1]?.value
  let rangeChange = (Number.isFinite(first) && Number.isFinite(last)) ? last - first : null
  let rangePct = (rangeChange != null && first) ? rangeChange / Math.abs(first) : null
  let rangeLabel = range.said
  if (ofToday) {
    rangeChange = headline.today
    rangePct = headline.todayPct
    if (headline.word === 'overnight') rangeLabel = 'Overnight'
  }
  const after = isIntraday ? evening : null

  const scrubChange = scrubbing ? series[scrub].value - series[0].value : null
  const scrubPct = scrubbing && series[0].value ? scrubChange / Math.abs(series[0].value) : null
  const scrubUp = (scrubChange ?? 0) >= 0

  const onScrub = (e) => {
    const el = wrapRef.current
    if (!el || !model) return
    const rect = el.getBoundingClientRect()
    if (!rect.width) return
    const frac = (e.clientX - rect.left) / rect.width
    setScrub(indexFromFraction(frac, series.length))
  }
  const clearScrub = () => setScrub(null)

  const changes = (
    <div className={styles.changes}>
      {scrubbing ? (
        <>
          {!full && <b className={styles.at} data-private>{money(shownValue)}</b>}
          <span className={`${styles.change} ${signClass(scrubChange)}`} data-private>
            {moneySigned(scrubChange)}
            {scrubPct != null && <>{' '}({percent(scrubPct, { signed: true, dp: 1, isRatio: true })})</>}
            <span className={styles.changeLabel}> {pointLabel(series[scrub])}</span>
          </span>
        </>
      ) : !full && ofToday ? (
        // the dollars of the day are in the figures over the chart
        <>
          <span className={`${styles.change} ${signClass(rangePct)}`}>{percent(rangePct, { signed: true, dp: 1 })}<span className={styles.changeLabel}> {rangeLabel.toLowerCase()}</span></span>
          {after && <span className={`${styles.change} ${signClass(after.pct)}`}>{percent(after.pct, { signed: true, dp: 2 })}<span className={styles.changeLabel}> after hours</span></span>}
        </>
      ) : (
        <>
          {rangeChange != null && (
            <span className={`${styles.change} ${signClass(rangeChange)}`} data-private>
              {moneySigned(rangeChange)}
              {rangePct != null && <>{' '}({percent(rangePct, { signed: true, dp: 1, isRatio: true })})</>}
              <span className={styles.changeLabel}> {rangeLabel}{model?.estimated && <span title="The days before your broker was connected are worked out from your trades">, partly estimated</span>}</span>
            </span>
          )}
          {after && (
            <span className={`${styles.change} ${styles.extChange} ${signClass(after.dollar)}`} data-private>
              {moneySigned(after.dollar)}
              {after.pct != null && <>{' '}({percent(after.pct, { signed: true, dp: 2, isRatio: true })})</>}
              <span className={styles.changeLabel}> After hours</span>
            </span>
          )}
        </>
      )}
      {/* WHICH MOMENT this number is from. The owner called the account "unreliable" over a $19.96 gap they could not
          account for: a difference you cannot explain reads as broken whatever its size. Nothing on an all-live book: a
          label on every screen is noise. Of the longer periods, a curve of closes, it is not true. */}
      {full && isIntraday && headline.from && <div className={styles.vintageNote} title="Where these prices came from">{headline.from}</div>}
    </div>
  )

  return (
    <section className={styles.hero} data-menus="theme" data-full={full || undefined} aria-label={full ? 'Account summary' : 'Account value over time'}>
      <header className={styles.top}>
        {full ? (
          <div className={styles.valueBlock}>
            <div className={styles.label}>
              Account value{isLive && <span title="Follows the market as it moves">, live</span>}
              {/* privacy mode's quick switch, where Robinhood puts it (lib/privacyMode.js) */}
              <PrivacyToggle />
            </div>
            <div className={styles.value} data-private>{money(shownValue)}</div>
            {changes}
          </div>
        ) : changes}
        <div className={styles.strip}>
          {full && <Metric label="Open P&L" value={moneySigned(aggregates?.unrealized ?? 0)} money tone={aggregates?.unrealized} />}
          {brokerCash != null && <Metric label="Cash" value={money(brokerCash)} money />}
          {full && account.brokerBuyingPower != null && <Metric label="Buying power" value={money(account.brokerBuyingPower)} money />}
          {marginUsed > 0 && <Metric label="Margin used" value={money(marginUsed)} money />}
          {full && <Metric label="Invested" value={aggregates?.invested == null ? '—' : percent(aggregates.invested, { dp: 1 })} />}
        </div>
        <div className={styles.period}>
          <ChoiceMenu ariaLabel="Period" value={range.period} options={PERIODS}
            onChange={(v) => { setScrub(null); setRange(RANGES.find((r) => r.period === v)) }} />
        </div>
      </header>

      {!model && !isLoading && (
        // ⛔ A price that could not be read is said: drawn without it, the curve of today would be made up.
        isIntraday && failedSymbols.length > 0 ? <LoadFailed compact what={`today's prices of ${named(failedSymbols)}`} error onRetry={retryToday} />
          : !isIntraday && perfError ? <LoadFailed compact what="your account value in this period" error={perfError} onRetry={refreshPerf} />
            : <p className={styles.none}>{isIntraday ? (loading ? 'Loading your positions…' : dayKnown ? noLineToday(shares, positions, sold) : 'There are no prices for your positions right now.') : 'No account values in this period yet.'}</p>
      )}
      {!model && isLoading && <div className={styles.toCome}><Waiting kind="chart" /></div>}

      {model && (
        <>
          <div
            ref={wrapRef}
            className={styles.chartWrap}
            onPointerDown={onScrub}
            onPointerMove={(e) => { if (scrub != null || e.buttons || e.pointerType === 'mouse') onScrub(e) }}
            onPointerLeave={clearScrub}
            onPointerUp={clearScrub}
            onPointerCancel={clearScrub}
          >
            <svg className={styles.svg} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id="heroFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={curveColor} stopOpacity="0.42" />
                  <stop offset="55%" stopColor={curveColor} stopOpacity="0.12" />
                  <stop offset="100%" stopColor={curveColor} stopOpacity="0" />
                </linearGradient>
              </defs>
              {/* period-open baseline (dotted) */}
              <line x1="0" y1={model.baselineY} x2="100" y2={model.baselineY}
                    stroke="var(--set-outline)" strokeWidth="1" strokeDasharray="2 3"
                    vectorEffect="non-scaling-stroke" />
              <path d={model.area} fill="url(#heroFill)" />
              <path
                d={model.line}
                fill="none"
                stroke={curveColor}
                strokeWidth="2.5"
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </svg>
            {scrubbing && (
              <>
                <div className={styles.tracker} style={{ left: `${model.coords[scrub].x}%` }} />
                <div
                  className={`${styles.dot} ${scrubUp ? styles.dotPos : styles.dotNeg}`}
                  style={{ left: `${model.coords[scrub].x}%`, top: `${model.coords[scrub].y}%` }}
                />
              </>
            )}
            {isLoading && <span className={styles.loading}>…</span>}
          </div>
          <div className={styles.dateAxis}>
            <span>{pointLabel(series[0])}</span>
            <span>{pointLabel(series[series.length - 1])}</span>
          </div>
        </>
      )}
    </section>
  )
}

/** Why there is no curve of today. `sent`: the positions the broker sent; `held`: with those typed in beside them; `sold`: what went today. */
function noLineToday(sent, held, sold) {
  const any = (list) => list.some((p) => p && !p.isOption && Number.isFinite(p.shares))
  if (any(sent) || sold?.length) return 'Today’s line starts when the market opens.'
  return any(held) ? 'Today’s line is drawn from the shares your broker sent, and there are none.' : 'Today’s line is drawn from shares, and you hold none.'
}

function Metric({ label, value, tone, money: isMoney = false }) {
  return (
    <div className={styles.metric}>
      <span className={styles.metricLabel}>{label}</span>
      <span className={`${styles.metricValue} ${signClass(tone)}`} data-private={isMoney || undefined}>
        {value}
      </span>
    </div>
  )
}
