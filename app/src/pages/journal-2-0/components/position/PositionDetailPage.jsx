/**
 * One holding's own page, /journal-2-0/position/:sym.
 *
 *   the head     the way back, then the symbol, the company, the price now, Research, and what can be done with the position
 *   yours        what it has made and what it is worth (a strip per side), your options in it, anything worth knowing today, the
 *                chart, the notes linked to it, the market on the day it was opened, and every trade you made in it
 *   the company  the news, then its stats, earnings, analyst ratings and what it does, folded, each with its one fact
 *
 * A part with nothing to say is not drawn. A read that FAILED says so.
 *
 * Whatever is open can be changed, closed and deleted here (hooks/usePositionActions.jsx), with the same forms as in the open book.
 * One thing open: from the head of the page. Several (bought in several goes, or options beside the shares): each from its own row.
 */
import { useId, useMemo, useState, Suspense } from 'react'
import { Link, useOutletContext, useParams } from 'react-router-dom'
import useSWR from 'swr'
import { useIsPhone } from '../../../../hooks/useBreakpoint'
import useFundamentalSnapshot from '../../../../hooks/useFundamentalSnapshot'
import useRealtimePrices from '../../../../hooks/useRealtimePrices'
import useBrokerMarkPreference from '../../../../hooks/useBrokerMarkPreference'
import useShownSession from '../../../../hooks/useShownSession'
import useEarningsTable from '../../../../hooks/useEarningsTable'
import MenuButton from '../../board/MenuButton'
import useJ2OptionMarks from '../../hooks/useJ2OptionMarks'
import useJ2OptionStrategies from '../../hooks/useJ2OptionStrategies'
import useJ2Positions from '../../hooks/useJ2Positions'
import useJ2Trades from '../../hooks/useJ2Trades'
import lazyChunk from '../../lib/lazyChunk'
import useAccountNames from '../../hooks/useAccountNames'
import useAccountSize from '../../hooks/useAccountSize'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import useJ2PositionsAttention from '../../hooks/useJ2PositionsAttention'
import useTradingMode from '../../hooks/useTradingMode'
import usePositionActions from '../../hooks/usePositionActions'
import useAnimatedNumber from '../../../../hooks/useAnimatedNumber'
import { optionToRow } from '../../lib/openBook'
import { optionClosedToRow } from '../../lib/optionCalcs'
import { positionChoices } from '../../lib/positionChoices'
import { yourPositionModel, statsModel, analystModel } from '../../lib/positionDetail'
import { dayPctAt, money, moneySigned, percent, priceNow } from '../../../../lib/journal-2-0'
import { symbolKey } from '../../../../lib/journal-2-0/scope'
import BackLink from '../BackLink'
import HoldingsList from '../HoldingsList'
import LoadFailed from '../LoadFailed'
import ResearchMenu from '../ResearchMenu'
import TradeDrawer from '../TradeDrawer'
import { Figure, NoFigure, Signed } from '../pageParts'
import LinkedNotesPanel from '../notebook/LinkedNotesPanel'
import EntryContextCard from '../EntryContextCard'
import AboutSection from './AboutSection'
import StatsSection from './StatsSection'
import NewsSection from './NewsSection'
import AnalystSection from './AnalystSection'
import EarningsSection from './EarningsSection'
import HistorySection from './HistorySection'
import p from '../pageParts.module.css'
import styles from './PositionDetailPage.module.css'
import { sectionFetcher } from '../../../../components/research/sections/sectionFetch'
import DefaultSizeMarker from '../../../../components/account/DefaultSizeMarker'
import { factCaveat, factDay, factSource } from '../../../../lib/attentionWords'

// The SAME chart the /charts workspace renders — identity row, session toggle,
// market clock, timeframe bar, market-cap/earnings/UCT-rating meta, settings
// gear and drawing tools. Lazy, so none of it lands in the eager entry chunk.
const ChartPane = lazyChunk(() => import('../../../../components/chart/pane/ChartPane'))

// TERM-033: a failed read THROWS (sectionFetcher), so SWR keeps the last good answer and a
// failure is a stated state, never a `null` that reads like an empty answer. The sections
// fed by these reads hide when they have nothing; News says when its read FAILED instead
// (a missing News section on a held name reads as "no news"). A 402 is an absent answer.
const fetcher = (url) => sectionFetcher(url).then((d) => (d?.paywalled ? null : d))

// Journal is NOT Daily/Weekly-only (that CLAUDE.md note is stale) — these are
// the five codes the page has always supported, now handed to ChartPane's
// canonical timeframe bar instead of a bespoke local row.
const TF_CODES = ['5', '30', '60', 'D', 'W']

/**
 * Combine multiple open J2 rows on the same symbol+side into one RH-style
 * position (total shares, weighted avg cost). Mixed long/short books render
 * one block per side. `lots`: the rows themselves, for what the day made: each
 * counts from its own start (the fill of one bought today, the close before else).
 */
export function combinePositions(rows) {
  const bySide = new Map()
  for (const p of rows || []) {
    const cur = bySide.get(p.side)
    if (!cur) {
      bySide.set(p.side, { ...p, lots: [p] })
      continue
    }
    const shares = (cur.shares || 0) + (p.shares || 0)
    const cost = (cur.entryPrice || 0) * (cur.shares || 0) + (p.entryPrice || 0) * (p.shares || 0)
    bySide.set(p.side, {
      ...cur,
      lots: [...cur.lots, p],
      shares,
      entryPrice: shares ? cost / shares : cur.entryPrice,
      entryDate: p.entryDate < cur.entryDate ? p.entryDate : cur.entryDate,
      brokerPrice: Number.isFinite(cur.brokerPrice) ? cur.brokerPrice : p.brokerPrice,
    })
  }
  return [...bySide.values()]
}

/**
 * P1-19 fix — raw (pre-combinePositions) j2_positions.id list per side, for
 * the given symbol. The thesis-trade link attaches to a RAW position id, but
 * combinePositions() above merges same-side rows into one display block and
 * keeps only the first row's id -- so a member who scaled into a side across
 * two "Add position" calls (two distinct ids, possibly two distinct thesis
 * notes) would silently lose one link if the linked-notes lookup read off
 * the merged model instead of this.
 */
export function idsBySide(rows, sym) {
  const map = new Map()
  for (const p of rows || []) {
    if (symbolKey(p.symbol) !== symbolKey(sym) || p.id == null) continue
    const arr = map.get(p.side) || []
    if (!arr.includes(p.id)) arr.push(p.id)
    map.set(p.side, arr)
  }
  return map
}

const TRADES = { to: '/journal?j2tab=positions', label: 'Trades' }     // where a page opened from a link goes back to

export default function PositionDetailPage() {
  const frame = useOutletContext()
  const { settings } = frame || {}
  const framed = frame ? '' : undefined       // inside the Journal's own frame, which has a margin already (pageParts.module.css)
  const onPhone = useIsPhone()
  const { sym: rawSym } = useParams()
  const sym = (rawSym || '').toUpperCase().trim()
  const [tf, setTf] = useState('D')

  const { data: snapshot } = useFundamentalSnapshot(sym)
  const { prices } = useRealtimePrices(sym ? [sym] : [])
  const liveRaw = prices?.[sym]

  const { data: barsData } = useSWR(
    sym ? `/api/bars/${encodeURIComponent(sym)}?tf=D&bars=30` : null, fetcher,
    { revalidateOnFocus: false },
  )
  const { data: newsData, error: newsError } = useSWR(
    sym ? `/api/chart-news/${encodeURIComponent(sym)}?days=30` : null, fetcher,
    { revalidateOnFocus: false },
  )
  const { data: grades } = useSWR(
    sym ? `/api/earnings/analyst-grades/${encodeURIComponent(sym)}` : null, fetcher,
    { revalidateOnFocus: false },
  )
  const { data: earningsTable } = useEarningsTable(sym)

  // Resilience: when the live feed is quiet/down, fall back to the last daily
  // close from the bars we already fetched — a real price beats a permanent
  // shimmer or an all-dash Your position. No change % without a live snapshot.
  const live = useMemo(() => {
    if (liveRaw?.price != null) return liveRaw
    const bars = barsData?.bars
    const lastClose = bars?.length ? bars[bars.length - 1]?.c : undefined
    return Number.isFinite(lastClose) ? { price: lastClose } : liveRaw
  }, [liveRaw, barsData])

  const { positions, refresh: refreshPositions, error: positionsError, failed: noPositions } = useJ2Positions()
  const { trades, refresh: refreshTrades, error: tradesError, failed: noTrades } = useJ2Trades()
  const { accountId, account: selectedAccount, accounts } = useJ2SelectedAccount()
  const accountNames = useAccountNames()
  // Same batch endpoint + hook PortfolioAttentionBanner uses on Open positions
  // (Attention Signal Propagation V1) — reused verbatim, never a new
  // single-symbol call. Entry is simply absent for a symbol with no open
  // position (or while data hasn't loaded), which this page's existing
  // null-safe convention already renders as "section hidden." A total fetch
  // FAILURE is a distinct case (S8 / Attention Freshness Propagation V1) —
  // previously indistinguishable from "no position"/"still loading," so a
  // real outage silently looked like nothing to show.
  const { attention, error: attentionError, retry: askAttention } = useJ2PositionsAttention()
  const attentionEntry = attention[sym]

  const todayIso = useShownSession()
  // One stock, one page: shares stand in the Journal as BRK-B, an option put in by hand as it was typed (BRK.B), and a link carries either.
  const ofThis = useMemo(() => (symbol) => symbolKey(symbol) === symbolKey(sym), [sym])
  // As they were bought: each one is changed and closed by itself.
  const lots = useMemo(() => positions.filter((p) => ofThis(p.symbol)), [positions, ofThis])
  const symPositions = useMemo(() => combinePositions(lots), [lots])
  // See idsBySide's own docstring (P1-19 fix) for why this reads the raw,
  // pre-merge position list rather than symPositions/positionModels.
  const rawIdsBySide = useMemo(() => idsBySide(positions, sym), [positions, sym])
  // The member's options on it, open and closed.
  const { strategies: openOptions, refresh: refreshOptions, error: optionsError, failed: noOptions } = useJ2OptionStrategies({ status: 'open' })
  const { strategies: closedOptions, refresh: refreshEnded, error: endedError, failed: noEnded } = useJ2OptionStrategies({ status: 'ended' })
  // A read that failed must not look like a stock that was never traded.
  const unread = [
    { what: 'your positions', error: (noPositions && positionsError) || (noOptions && optionsError), retry: () => Promise.all([refreshPositions(), refreshOptions()]) },
    { what: 'your past trades', error: (noTrades && tradesError) || (noEnded && endedError), retry: () => Promise.all([refreshTrades(), refreshEnded()]) },
  ]
  const { showsOption } = useTradingMode(settings)
  const options = useMemo(() => openOptions.filter((o) => ofThis(o.underlying) && showsOption(o)), [showsOption, openOptions, ofThis])
  const { marks: optionMarks } = useJ2OptionMarks({ enabled: options.length > 0 })
  const symTrades = useMemo(
    () => [...trades.filter((t) => ofThis(t.symbol)), ...closedOptions.filter((o) => ofThis(o.underlying) && showsOption(o)).map(optionClosedToRow)],
    [trades, closedOptions, showsOption, ofThis],
  )
  const [optionTrade, setOptionTrade] = useState(null)
  const { acts, forms } = usePositionActions({ settings, prices, refreshPositions, refreshOptions })
  const choicesFor = (row) => positionChoices(row, { acts })
  const things = [...lots, ...options.map((o) => optionToRow(o, optionMarks))]
  const one = things.length === 1 ? things[0] : null
  const { size: accountSize, isDefault: defaultSize } = useAccountSize(settings)

  // Same mark preference the hero and holdings rows use — a detail page that
  // priced off the other vendor would disagree with the row you clicked.
  const preferBrokerMarks = useBrokerMarkPreference(selectedAccount, { accounts, positions })
  const positionModels = useMemo(
    () => symPositions
      .map((p) => yourPositionModel(p, live, accountSize, todayIso, preferBrokerMarks))
      .filter(Boolean),
    [symPositions, live, accountSize, todayIso, preferBrokerMarks],
  )
  const stats = useMemo(
    () => statsModel(snapshot?.metrics, barsData?.bars, live),
    [snapshot, barsData, live],
  )
  const analyst = useMemo(() => analystModel(grades), [grades])

  // The price of "Your position" below and of the row this page was opened from. ⛔ (2027-01-02) At night, with the broker read after the close, the
  // head said "$103.50 +3.50% today" over a position that stood at $102.00 and had made +2.00%.
  const ofBroker = preferBrokerMarks ? symPositions.find((q) => Number.isFinite(q.brokerPrice)) : null
  const now = ofBroker ? ofBroker.brokerPrice : priceNow(live)
  const price = useAnimatedNumber(now)   // slides on ticks, snaps on load
  const changePct = dayPctAt(now, ofBroker, live, todayIso, Boolean(ofBroker))
  // Until the company is known its feed answers with the symbol itself, which the page already says.
  const company = snapshot?.name && snapshot.name.toUpperCase() !== sym ? snapshot.name : null
  const back = <div className={p.top}><BackLink fallback={TRADES} /></div>

  if (!sym) return <div className={p.page} data-framed={framed}>{back}<p className={p.text}>No symbol.</p></div>

  return (
    <div className={p.page} data-framed={framed} data-rows-of-book="">
      {back}

      <header className={p.head}>
        <h1 className={p.name} tabIndex={-1} data-route-landing="">{sym}</h1>
        <span className={`${p.words} ${styles.words}`}>
          {company && <span className={styles.company}>{company}</span>}
          {Number.isFinite(price) && <span className={styles.price}>{/* privacy: price */ money(price)}</span>}
          {Number.isFinite(changePct) && <span className={styles.fixed}><Signed n={changePct}>{percent(changePct, { dp: 2, signed: true, isRatio: false })}</Signed> today</span>}
        </span>
        <div className={p.acts}>
          <ResearchMenu symbol={sym} from="position" fromId={sym} className={p.act}><span className={p.actWord}>Research</span></ResearchMenu>
          {one && (
            <>
              <button type="button" className={`${p.act} ${styles.closeIt}`} onClick={() => (one.isOption ? acts.closeOption(one.strategy) : acts.close(one))}>{one.isOption ? 'Close strategy' : 'Close position'}</button>
              <MenuButton label={`Options for ${one.symbol}`} menuLabel={one.symbol} title="Options" testId="position-menu" className={p.act} items={choicesFor(one)} />
            </>
          )}
        </div>
      </header>

      <LoadFailed failures={unread} />
      {positionModels.map((m) => <YourPosition key={m.side} model={m} named={positionModels.length > 1} defaultSize={defaultSize} />)}
      {options.length > 0 && (
        <section className={p.card} aria-label={`Your options in ${sym}`} data-testid="your-options">
          <h2 className={p.title}>Your options in {sym}</h2>
          <HoldingsList optionStrategies={options} optionMarks={optionMarks} accountNames={accountNames} choicesFor={choicesFor} here />
        </section>
      )}
      <Attention entry={attentionEntry} error={attentionError} onRetry={askAttention} />

      <div className={p.chart}>
        <div className={p.chartBox}>
          {/* ChartPane is the SAME chart /charts renders — identity row, session
              toggle, clock, canonical timeframe bar, settings gear. `tfCodes`
              locks the bar to this page's five codes; `onSymbolChange` is omitted so the identity row is a
              static label, not a search box — this page IS the symbol.
              `stored={null}` with no `onStore` = the user's own chart everywhere. */}
          <Suspense fallback={<div className={p.chartWait}>Loading chart…</div>}>
            <ChartPane
              sym={sym}
              tf={tf}
              onTfChange={setTf}
              stored={null}
              tfCodes={TF_CODES}
              // The page names the symbol just above, and the big faded name lay over the candles. On a phone the averages
              // and the range buttons covered them too.
              stockChartProps={{ height: '100%', showDrawingTools: false, hideWatermark: true, hideLegend: onPhone, hideScaleToggle: onPhone, ...(onPhone ? { showRangeSelector: false } : {}) }}
            />
          </Suspense>
        </div>
      </div>

      {/* A side bought in several goes is several lots, each with its own notes and its own day. The market at entry is
          drawn for the lots it was kept for: one line per lot saying it was not would be most of the page. */}
      {positionModels.flatMap((m) => rawIdsBySide.get(m.side) || []).map((id, i) => (
        <LinkedNotesPanel key={`notes-${id}`} tradeRef={String(id)} tradeRefType="position" quiet={i > 0} />
      ))}
      {positionModels.flatMap((m) => rawIdsBySide.get(m.side) || []).map((id) => (
        <EntryContextCard key={`market-${id}`} kind="position" id={id} skipLink onlyKept />
      ))}

      <HistorySection sym={sym} trades={symTrades} positions={lots} choicesFor={choicesFor} onOption={setOptionTrade} />

      <NewsSection items={newsData?.news} failed={!newsData && !!newsError} />
      <StatsSection rows={stats} />
      <EarningsSection quarterly={earningsTable?.quarterly} />
      <AnalystSection model={analyst} priceTarget={grades?.price_target} composite={snapshot?.composite} />
      <AboutSection about={snapshot?.about} sector={snapshot?.sector} industry={snapshot?.industry} />

      <TradeDrawer trade={optionTrade} accountId={accountId} onClose={() => setOptionTrade(null)} />
      {forms}
    </div>
  )
}

/** What the holding has made and what it is worth. `named`: the member is long AND short, so each strip says which. `defaultSize`: the
 *  share of the account rests on a size the member never set. */
function YourPosition({ model, named, defaultSize }) {
  const { side, shares, avgCost, marketValue, diversityPct, todayDollar, totalReturnDollar, totalReturnPct } = model
  const noPrice = <NoFigure why="There is no price for it right now." />
  return (
    <section className={p.card} aria-label={named ? `Your ${side.toLowerCase()} position` : 'Your position'} data-testid="your-position">
      {named && <h2 className={p.title}>{side}</h2>}
      <div className={`${p.figures} ${p.lead}`} style={{ '--rest': 5, '--phone': 3 }}>
        <Figure name="Unrealized P&L">
          {totalReturnDollar == null ? noPrice : (
            <>
              <Signed n={totalReturnDollar} big data-private>{moneySigned(totalReturnDollar)}</Signed>{' '}
              {totalReturnPct != null && <Signed n={totalReturnPct}>{percent(totalReturnPct, { dp: 2, signed: true })}</Signed>}
            </>
          )}
        </Figure>
        <Figure name="Today">{todayDollar == null ? noPrice : <Signed n={todayDollar} data-private>{moneySigned(todayDollar)}</Signed>}</Figure>
        <Figure name={side === 'Short' ? 'Shares (short)' : 'Shares'}><span data-private>{shares ?? '—'}</span></Figure>
        <Figure name="Average cost">{avgCost == null ? '—' : /* privacy: price */ money(avgCost)}</Figure>
        <Figure name="Value">{marketValue == null ? noPrice : <span data-private>{money(marketValue)}</span>}</Figure>
        <Figure name="% of account">
          {diversityPct != null ? <>{percent(diversityPct, { dp: 1 })} <DefaultSizeMarker on={defaultSize} style={{ fontSize: 11.5, fontWeight: 400 }} /></>
            : marketValue == null ? noPrice : <NoFigure why="The size of your account is not known." />}
        </Figure>
      </div>
    </section>
  )
}

/** What is worth knowing about it today, on one card. Nothing to say, nothing drawn; a check that failed is said. */
function Attention({ entry, error, onRetry }) {
  const failed = !!error
  const titleId = useId()
  const facts = entry?.facts || []
  const partly = !!entry?.status && entry.status !== 'ok'
  if (!failed && !facts.length && !partly) return null
  return (
    <section className={`${p.card} ${facts.length ? '' : p.line}`} aria-labelledby={titleId} data-testid={failed ? 'position-attention-unavailable' : 'position-attention'}>
      <h2 id={titleId} className={p.title}>Worth knowing today</h2>
      {failed ? <LoadFailed what="today's updates" error={error} onRetry={onRetry} /> : (
        <>
          {facts.length > 0 && (
            <ul className={p.rows}>
              {facts.map((f, i) => (
                <li key={`${f.kind}-${i}`} className={styles.row}>
                  <span className={p.text}>{f.label}</span>
                  {/* The fact's own date, source and age, never this computer's clock. */}
                  <span className={styles.meta}>{[f.as_of && (factDay(f.as_of) || f.as_of), f.source && factSource({ source: f.source }), factCaveat(f)].filter(Boolean).join(' · ')}</span>
                </li>
              ))}
            </ul>
          )}
          {partly && <p className={p.quiet}>Some of it could not be checked.</p>}
        </>
      )}
    </section>
  )
}
