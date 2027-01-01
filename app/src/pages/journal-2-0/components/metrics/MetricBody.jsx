/** What one card of "My metrics" shows: the answer of GET /api/j2/metrics for its key (metrics_registry.py). */
import PrivateDollars from '../../../../components/a11y/PrivateDollars'
import { dateWord, money, moneySigned, percent } from '../../../../lib/journal-2-0'
import { monthLabel } from '../../lib/calendar'
import { hourWord, listed, noOpenDayText, noTimeText, plural, rateOf, rateText, rText, tooFew, weekdayWord } from '../analytics/partWords'
import { Figure, Figures, Nothing, StatTable } from '../analytics/parts'
import p from '../analytics/parts.module.css'

const share = (v) => (v == null ? '—' : percent(v, { dp: 0 }))
const ratio = (v) => (v == null ? '—' : Number(v).toFixed(2))
/** Of `n` things the share `v` is this many: the server rounds the share, not the count. */
const countOf = (v, n) => (v == null ? null : Math.round(v * n))

const NAME = (label, cell) => ({ key: 'name', label, cell })
const PNL = { key: 'pnl', label: 'Net P&L', main: true, money: true, sign: (r) => r.pnl, cell: (r) => moneySigned(r.pnl) }   // privacy: a money column (StatTable)
const TRADES = { key: 'n', label: 'Trades', cell: (r) => r.trades }
const WIN = { key: 'win', label: 'Win rate', cell: rateOf }
const AVG_R = { key: 'r', label: 'Average R', cell: (r) => rText(r.avgR) }

function Consistency({ d }) {
  if (!d.tradingDays) return <Nothing>No closed trades in these dates.</Nothing>
  const few = tooFew(d.tradingDays)
  return (
    <Figures>
      <Figure label="Profitable days" value={rateText(d.profitableDayPct, d.tradingDays, countOf(d.profitableDayPct, d.tradingDays))} few={few} note={few ? 'Too few days to judge' : null} />
      <Figure label="Best day" value={d.bestDay ? moneySigned(d.bestDay.pnl) : '—'} sign={d.bestDay?.pnl} money note={d.bestDay ? dateWord(d.bestDay.date) : null} />
      <Figure label="Worst day" value={d.worstDay ? moneySigned(d.worstDay.pnl) : '—'} sign={d.worstDay?.pnl} money note={d.worstDay ? dateWord(d.worstDay.date) : null} />
      <Figure label="Day-to-day swing" value={d.dailyStdev == null ? '—' : money(d.dailyStdev)} money />
      <Figure label="From your best day" value={share(d.largestDayShare)} note="of all you gained" />
      <Figure label="From your best 3 days" value={share(d.top3DayShare)} note="of all you gained" />
    </Figures>
  )
}

function Ratios({ d }) {
  if (d.sharpe == null && d.sortino == null && d.calmar == null) {
    return <Nothing>{d.tradingDays < d.minTradingDays ? `This needs ${d.minTradingDays} days with a closed trade. You have ${d.tradingDays}.` : 'This needs the balance the account started with. You can set it under Accounts.'}</Nothing>
  }
  return (
    <Figures>
      <Figure label="Sharpe" value={ratio(d.sharpe)} />
      <Figure label="Sortino" value={ratio(d.sortino)} />
      <Figure label="Calmar" value={ratio(d.calmar)} />
      <Figure label="Return in a year" value={percent(d.annualizedReturn, { dp: 1, signed: true })} sign={d.annualizedReturn} />
      <Figure label="Max drawdown" value={percent(d.maxDrawdownPct, { dp: 1 })} sign={d.maxDrawdownPct} />
    </Figures>
  )
}

function Payoff({ d }) {
  if (!d.decisive) return <Nothing>No closed trades in these dates.</Nothing>
  const few = tooFew(d.decisive)
  return (
    <>
      <Figures>
        <Figure label="Win rate" value={rateText(d.winRate, d.decisive, countOf(d.winRate, d.decisive))} few={few} note={few ? 'Too few to judge' : null} />
        <Figure label="Average win" value={d.avgWin == null ? '—' : moneySigned(d.avgWin)} sign={d.avgWin} money />
        <Figure label="Average loss" value={d.avgLoss == null ? '—' : moneySigned(-Math.abs(d.avgLoss))} sign={d.avgLoss == null ? null : -1} money />
        <Figure label="Payoff ratio" value={ratio(d.payoff)} few={few} />
        {d.kelly != null && <Figure label="Kelly" value={percent(d.kelly, { dp: 1 })} />}
        {d.halfKelly != null && <Figure label="Half Kelly" value={percent(d.halfKelly, { dp: 1 })} />}
      </Figures>
      {d.kelly == null && d.decisive < d.minDecisive && <p className={p.foot}>Kelly needs {d.minDecisive} wins and losses. You have {d.decisive}.</p>}
    </>
  )
}

const HELD = { 'same day': 'Same day', '1-3d': '1 to 3 days', '4-10d': '4 to 10 days', '11-30d': '11 to 30 days', '>30d': 'Over 30 days' }

function Times({ d }) {
  const held = (d.holdBuckets || []).filter((b) => b.trades > 0)
  if (!d.byHour?.length && !d.byWeekday?.length && !held.length) return <Nothing>No closed trades in these dates.</Nothing>
  const left = [d.hourUnknown > 0 && noTimeText(d.hourUnknown, d.byHour?.length > 0), d.holdUnknown > 0 && noOpenDayText(d.holdUnknown, held.length > 0)].filter(Boolean)
  return (
    <>
      <div className={p.pair}>
        {d.byHour?.length > 0 && <StatTable titled label="By hour closed" columns={[NAME('Hour closed, New York', (r) => hourWord(r.hour)), PNL, TRADES, WIN]} rows={d.byHour} keyOf={(r) => r.hour} />}
        {d.byWeekday?.length > 0 && <StatTable titled label="By weekday" columns={[NAME('Weekday', (r) => weekdayWord(r.weekday)), PNL, TRADES, WIN]} rows={d.byWeekday} keyOf={(r) => r.weekday} />}
        {held.length > 0 && <StatTable titled label="By time held" columns={[NAME('Time held', (r) => HELD[r.bucket] || r.bucket), PNL, TRADES, AVG_R]} rows={held} keyOf={(r) => r.bucket} />}
      </div>
      {left.length > 0 && <p className={p.foot}>{left.join(' ')}</p>}
    </>
  )
}

function Risk({ d }) {
  const { stop = 0, trueR = 0, maxRisk = 0, unknown = 0 } = d.sources || {}
  if (d.median == null) return <Nothing>This needs trades with a stop, or option trades that you closed in the Journal and whose loss is limited.</Nothing>
  const from = listed([stop && `the stop of ${plural(stop, 'trade')}`, trueR && `the R of ${plural(trueR, 'trade')}`, maxRisk && `the most that ${plural(maxRisk, 'option trade')} could lose`].filter(Boolean))
  return (
    <>
      <Figures>
        <Figure label="Half of your trades risk less than" value={money(d.median)} money />
        <Figure label="Average" value={money(d.mean)} money />
        <Figure label="9 of 10 risk less than" value={money(d.p90)} money />
        <Figure label="Largest" value={money(d.max)} money />
      </Figures>
      <p className={p.foot}>From {from}.{unknown > 0 && ` ${plural(unknown, 'trade has', 'trades have')} no stop and no R.`}</p>
    </>
  )
}

const PAIRS = [
  ['thisMonth', 'This month'], ['lastMonth', 'Last month'],
  ['thisQuarter', 'This quarter'], ['lastQuarter', 'Last quarter'],
  ['ytd', 'This year'], ['priorYtd', 'Last year, up to the same day'],
]

function Periods({ d }) {
  const rows = PAIRS.filter(([key]) => d[key]).map(([key, name]) => ({ key, name, pnl: d[key].netPnl, ...d[key] }))
  return <StatTable label="Each period and the one before" columns={[NAME('Period', (r) => r.name), PNL, TRADES, WIN, AVG_R]} rows={rows} keyOf={(r) => r.key} />
}

function Fees({ d }) {
  if (!d.trades) return <Nothing>No closed trades in these dates.</Nothing>
  return (
    <Figures>
      <Figure label="Fees paid" value={money(d.totalFees)} money />
      <Figure label="For each trade" value={d.feesPerTrade == null ? '—' : money(d.feesPerTrade)} money />
      <Figure label="Of what your winners made" value={d.feesVsGrossProfit == null ? '—' : percent(d.feesVsGrossProfit, { dp: 1 })} />
      <Figure label="Net P&L" value={moneySigned(d.netPnl)} sign={d.netPnl} money />
      <Figure label="P&L without them" value={moneySigned(d.feeFreePnl)} sign={d.feeFreePnl} money />
    </Figures>
  )
}

/** The server names a size "< $1,000", "$1,000-$2,500" or "> $2,500". */
const sizeWords = (label) => String(label).replace(/^< /, 'Under ').replace(/^> /, 'Over ').replace(/(\d)-\$/, '$1 to $')

function Sizes({ d }) {
  if (!d.buckets?.length) return <Nothing>This needs at least 4 closed trades with a price and a number of shares.</Nothing>
  return (
    <>
      <StatTable
        label="Results by size at entry" columns={[NAME('Size at entry', (r) => <PrivateDollars text={sizeWords(r.label)} />), { ...PNL, bar: (r) => r.pnl }, TRADES, WIN]}
        rows={d.buckets} keyOf={(r) => r.label} countOf={(r) => r.trades}
      />
      {d.optionTrades > 0 && <p className={p.foot}>{plural(d.optionTrades, 'option trade has', 'option trades have')} no share size and {d.optionTrades === 1 ? 'is' : 'are'} not in it.</p>}
    </>
  )
}

function NextTrades({ d }) {
  if (!d.terminal) return <Nothing>This needs {d.minTrades} closed trades. You have {d.trades}.</Nothing>
  return (
    <>
      <Figures>
        <Figure label="Half of the runs end above" value={moneySigned(d.terminal.p50)} sign={d.terminal.p50} money />
        <Figure label="9 of 10 runs end between" value={`${moneySigned(d.terminal.p5)} and ${moneySigned(d.terminal.p95)}`} money />
        <Figure label="Usual drawdown on the way" value={d.maxDrawdown?.p50 == null ? '—' : money(d.maxDrawdown.p50)} sign={d.maxDrawdown?.p50} money />
        <Figure label="In 1 of 20 runs, at least" value={d.maxDrawdown?.p95 == null ? '—' : money(d.maxDrawdown.p95)} sign={d.maxDrawdown?.p95} money />
        {d.probDown10 != null && <Figure label="Chance of losing 10% of the account" value={percent(d.probDown10, { dp: 1 })} />}
        {d.probDown20 != null && <Figure label="Chance of losing 20% of the account" value={percent(d.probDown20, { dp: 1 })} />}
      </Figures>
      <p className={p.foot}>{plural(d.paths, 'run')} of {d.horizon} trades, drawn from your own {plural(d.trades, 'trade')}.</p>
    </>
  )
}

const monthWords = (key) => { const [y, m] = String(key).split('-').map(Number); return y && m ? monthLabel(y, m) : key }
const AMOUNT = { key: 'amount', label: 'Amount', main: true, money: true, cell: (r) => money(r.amount) }   // privacy: a money column (StatTable)

function Dividends({ d }) {
  if (!d.count) return <Nothing>No dividends or interest yet. They come in with a connected broker.</Nothing>
  return (
    <>
      <Figures>
        <Figure label="Dividends" value={money(d.dividendsTotal)} money />
        <Figure label="Interest" value={money(d.interestTotal)} money />
      </Figures>
      <div className={`${p.pair} ${p.under}`}>
        {d.byMonth?.length > 0 && <StatTable label="Dividends by month" columns={[NAME('Month', (r) => monthWords(r.month)), AMOUNT]} rows={[...d.byMonth].reverse()} keyOf={(r) => r.month} />}
        {d.topSymbols?.length > 0 && <StatTable label="Symbols that paid the most" columns={[NAME('Symbols that paid the most', (r) => r.symbol), AMOUNT]} rows={d.topSymbols} keyOf={(r) => r.symbol} />}
      </div>
    </>
  )
}

const BODIES = {
  consistency: Consistency, risk_ratios: Ratios, payoff_kelly: Payoff, time_intel: Times, risk_per_trade: Risk, period_compare: Periods,
  fees_drag: Fees, size_buckets: Sizes, monte_carlo: NextTrades, dividends: Dividends,
}

export default function MetricBody({ metric, data }) {
  const Body = BODIES[metric]
  if (!Body) return <Nothing>This card is no longer part of the Journal. You can take it away under Edit.</Nothing>
  if (!data) return <Nothing>No answer for this card. Reload the page to try again.</Nothing>
  return <Body d={data} />
}
