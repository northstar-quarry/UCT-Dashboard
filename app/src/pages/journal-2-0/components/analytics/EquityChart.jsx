/**
 * The equity line: one chart, and a menu that says which line it draws.
 *   - Closed trades: the running result of the trades this page counts.
 *   - Account balance: the connected account, with its return, deposits and fees (PerformancePanel).
 *   - Account value: what the broker reported at the end of each day.
 * The last two are offered only to a member who has a connected account, and to them also before their first closed trade.
 * The choice is remembered on this computer.
 */
import { useMemo, useState } from 'react'
import useMobileSWR from '../../../../hooks/useMobileSWR'
import useBrokerMarkPreference from '../../../../hooks/useBrokerMarkPreference'
import useRealtimePrices from '../../../../hooks/useRealtimePrices'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import { currentPriceFor, dateWord, money, percent } from '../../../../lib/journal-2-0'
import { withAlpha } from '../../../../lib/theme'
import MenuButton from '../../board/MenuButton'
import Waiting from '../../board/Waiting'
import useJ2OptionMarks from '../../hooks/useJ2OptionMarks'
import useJ2OptionStrategies from '../../hooks/useJ2OptionStrategies'
import useJ2Positions from '../../hooks/useJ2Positions'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import useSpyBenchmark, { closeAtOrBefore } from '../../hooks/useSpyBenchmark'
import { fmtSignedDollar, fmtSignedPct, todayET } from '../../lib/calendar'
import { optionToRow } from '../../lib/openBook'
import LoadFailed from '../LoadFailed'
import PerformancePanel from '../PerformancePanel'
import Chart from './Chart'
import { lineAxis, moneyRoom, tipLines, tipMoney, useKit } from './charts'
import { plural } from './partWords'
import { Figure, Figures, Nothing, Part } from './parts'
import s from './parts.module.css'

const LINES = { closed: 'Closed trades', balance: 'Account balance', value: 'Account value' }
const LINE_KEY = 'uct.j2.insights.equityLine'
const remembered = () => { try { return window.localStorage.getItem(LINE_KEY) } catch { return null } }

const days = (dates, kit) => lineAxis(kit, dates, (d) => dateWord(d))
const under = (ink) => ({ color: withAlpha(ink.bright, 0.07) })

export default function EquityChart({ equity, performance, tradeCount }) {
  const { accountId, account, accounts } = useJ2SelectedAccount()
  const [picked, setPicked] = useState(remembered)
  const lines = [
    ...(tradeCount > 0 ? ['closed'] : []),
    ...(accountId && account?.balanceSource === 'broker' ? ['balance'] : []),
    ...((accounts || []).some((a) => a.balanceSource === 'broker') ? ['value'] : []),
  ]
  const line = lines.includes(picked) ? picked : lines[0]
  const pick = (v) => {
    setPicked(v)
    try { window.localStorage.setItem(LINE_KEY, v) } catch { /* the choice holds until the page is left */ }
  }
  const menu = lines.length > 1
    ? <ChoiceMenu ariaLabel="Equity line" value={line} options={lines.map((v) => ({ value: v, label: LINES[v] }))} onChange={pick} />
    : null

  if (!line) return null
  if (line === 'balance') return <PerformancePanel accountId={accountId} account={account} menu={menu} />
  if (line === 'value') return <AccountValue menu={menu} />
  return <ClosedTrades equity={equity} performance={performance} tradeCount={tradeCount} menu={menu} />
}

function ClosedTrades({ equity, performance, tradeCount, menu }) {
  const kit = useKit()
  const { ink } = kit
  const { kpis, curve } = equity
  const [show, setShow] = useState({ drawdown: false, open: false, spy: false })
  const flip = (k) => setShow((was) => ({ ...was, [k]: !was[k] }))
  const { closes, isError: spyFailed } = useSpyBenchmark(show.spy)
  const { accountId, account } = useJ2SelectedAccount()
  const { positions } = useJ2Positions()
  const ofBroker = useBrokerMarkPreference(account, { positions })
  const openNow = show.open && accountId != null
  const { strategies } = useJ2OptionStrategies({ status: 'open', enabled: openNow })
  const { marks } = useJ2OptionMarks({ enabled: openNow && strategies.length > 0 })
  const symbols = useMemo(() => (openNow ? positions.map((p) => p.symbol) : []), [positions, openNow])
  const { prices } = useRealtimePrices(symbols)

  const total = useMemo(() => (performance?.byDay || []).reduce((sum, d) => sum + d.pnl, 0), [performance])

  // What the open positions have made so far, at the prices of this moment, which are the open book's: those that have a price. An option logged by
  // hand never has one, and it was added as $0 and counted all the same.
  const book = useMemo(() => {
    if (!openNow) return null
    const made = [
      ...positions.map((p) => (currentPriceFor(p, prices, ofBroker) - p.entryPrice) * p.shares * (p.side === 'Short' ? -1 : 1)),
      ...strategies.map((s) => optionToRow(s, marks).optPnlDollar),
    ]
    const known = made.filter(Number.isFinite)
    return { count: made.length, unpriced: made.length - known.length, sum: made.length && !known.length ? null : known.reduce((sum, v) => sum + v, 0) }
  }, [openNow, positions, prices, ofBroker, strategies, marks])
  const unrealized = book?.sum ?? null

  const option = useMemo(() => {
    const dates = curve.map((d) => d.date)
    const line = curve.map((d) => d.equity)
    const last = curve[curve.length - 1]

    // SPY: the balance of the first day, held in SPY since that day.
    const firstClose = show.spy && closes && curve.length ? closeAtOrBefore(closes, curve[0].date) : null
    const spy = firstClose > 0
      ? curve.map((d) => { const c = closeAtOrBefore(closes, d.date); return c == null ? null : Math.round(curve[0].equity * (c / firstClose) * 100) / 100 })
      : null

    const now = unrealized != null && last ? last.equity + unrealized : null
    if (now != null) dates.push(todayET())

    const tip = (params) => {
      const i = params[0].dataIndex
      const d = curve[i]
      if (!d) return tipLines('With open positions, now', tipMoney(now))
      return tipLines(dateWord(d.date), `Balance ${tipMoney(d.equity)}`,
        show.drawdown && d.drawdown < 0 && `Drawdown ${tipMoney(d.drawdown)}`, spy?.[i] != null && `SPY ${tipMoney(spy[i])}`)
    }
    const main = { type: 'line', symbol: 'none', connectNulls: true }
    const series = [
      { ...main, name: 'Balance', data: line, itemStyle: { color: ink.bright }, lineStyle: { color: ink.bright, width: 2 }, areaStyle: under(ink) },
      spy && { ...main, name: 'SPY', data: spy, itemStyle: { color: ink.text }, lineStyle: { color: ink.text, width: 1.5, type: 'dashed' } },
      now != null && {
        ...main, name: 'With open positions', symbol: 'circle', symbolSize: 7, itemStyle: { color: ink.bright }, lineStyle: { color: ink.bright, width: 2, type: 'dotted' },
        data: [...line.map((v, i) => (i === line.length - 1 ? v : null)), now],
      },
    ].filter(Boolean)
    const x = days(dates, kit)
    const base = { ...kit.base, tooltip: { ...kit.base.tooltip, formatter: tip } }
    if (!show.drawdown) return { ...base, xAxis: x, yAxis: { ...kit.money, scale: true }, series }
    // The drawdown is a strip under the line, on its own scale and the same days.
    const reach = [...line, ...(spy || []), now, ...curve.map((d) => d.drawdown)].filter(Number.isFinite)
    const side = { left: moneyRoom(Math.min(...reach), Math.max(...reach)), right: 12, containLabel: false }
    return {
      ...base,
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: [{ ...side, top: 12, height: 190 }, { ...side, top: 220, height: 62 }],
      xAxis: [{ ...x, axisLabel: { show: false } }, { ...x, gridIndex: 1 }],
      yAxis: [{ ...kit.money, scale: true }, { ...kit.money, gridIndex: 1, max: 0, splitNumber: 2 }],
      series: [...series, {
        ...main, name: 'Drawdown', xAxisIndex: 1, yAxisIndex: 1, data: curve.map((d) => d.drawdown),
        itemStyle: { color: ink.down }, lineStyle: { color: ink.down, width: 1.5 }, areaStyle: { color: withAlpha(ink.down, 0.14) },
      }],
    }
  }, [curve, kit, ink, show.spy, show.drawdown, closes, unrealized])

  const legend = [
    ['main', 'Balance'], show.drawdown && ['down', 'Drawdown'], show.spy && closes && ['quiet', 'The same money in SPY', true], unrealized != null && ['main', 'With open positions', true],
  ].filter(Boolean)

  return (
    <Part
      title="Equity"
      help="Your balance after each closed trade. Open positions are not in it."
      right={(
        <>
          {menu}
          <MenuButton label="Options for the equity chart" className={s.icon} testId="equity-menu" items={[
            { label: 'Drawdown under the line', tick: show.drawdown, run: () => flip('drawdown') },
            { label: 'Compare with SPY', tick: show.spy, run: () => flip('spy') },
            { label: accountId == null ? 'Open positions now (choose one account)' : 'Open positions now', tick: openNow, off: accountId == null, run: () => flip('open') },
          ]} />
        </>
      )}
    >
      <Figures>
        <Figure label="Net P&L" value={fmtSignedDollar(total)} sign={total} money lead note={plural(tradeCount, 'closed trade')} />
        <Figure label="Peak P&L" value={fmtSignedDollar(kpis.peakPnl)} sign={kpis.peakPnl} money />
        <Figure label="Max drawdown" value={fmtSignedDollar(kpis.maxDrawdown)} sign={kpis.maxDrawdown} money note={fmtSignedPct(kpis.maxDrawdownPct, 1)} />
        <Figure label="Drawdown now" value={fmtSignedDollar(kpis.currentDrawdown)} sign={kpis.currentDrawdown} money />
        <Figure label="Longest drawdown" value={plural(kpis.longestUnderwaterDays, 'day')} note={kpis.longestUnderwaterFrom && `${dateWord(kpis.longestUnderwaterFrom)} to ${kpis.longestUnderwaterTo ? dateWord(kpis.longestUnderwaterTo) : 'your last trade'}`} />
        {book && <Figure label="Open positions" value={unrealized == null ? '—' : fmtSignedDollar(unrealized)} sign={unrealized} money note={openWords(book)} />}
      </Figures>
      {curve.length > 1 && (
        <div className={s.under}>
          {legend.length > 1 && <Legend items={legend} />}
          <Chart option={option} money height={show.drawdown ? 310 : 270} label="Balance after each closed trade" />
          {show.spy && spyFailed && !closes && <LoadFailed what="the prices of SPY" error={spyFailed} compact />}
        </div>
      )}
    </Part>
  )
}

/** "4 positions, 1 without a price", or "2 positions without a price" when that is every one of them. */
const openWords = ({ count, unpriced }) => (unpriced && unpriced < count ? `${plural(count, 'position')}, ${unpriced} without a price` : `${plural(count, 'position')}${unpriced ? ' without a price' : ''}`)

function Legend({ items }) {
  return (
    <ul className={s.legend}>
      {items.map(([ink, name, dash]) => <li key={name}><i data-ink={ink} data-dash={dash || undefined} />{name}</li>)}
    </ul>
  )
}

const fetcher = (url) => fetch(url, { credentials: 'include' }).then((r) => {
  if (!r.ok) throw new Error(`${r.status}`)
  return r.json()
})
const SPANS = [['31', '1 month'], ['93', '3 months'], ['366', '1 year'], ['1830', 'All time']].map(([value, label]) => ({ value, label }))

function AccountValue({ menu }) {
  const kit = useKit()
  const { ink } = kit
  const [span, setSpan] = useState('93')
  const { data, error, isLoading, mutate } = useMobileSWR(`/api/j2/broker/equity-curve?days=${span}`, fetcher, { revalidateOnFocus: false, refreshInterval: 0 })
  const points = useMemo(() => (Array.isArray(data?.points) ? data.points.filter((p) => p.equity != null) : []), [data])
  const option = useMemo(() => ({
    ...kit.base,
    tooltip: {
      ...kit.base.tooltip,
      formatter: (params) => {
        const p = points[params[0].dataIndex]
        return tipLines(dateWord(p.date), `Account value ${tipMoney(p.equity)}`, p.cash != null && `Cash ${tipMoney(p.cash)}`, p.marketValue != null && `Positions ${tipMoney(p.marketValue)}`)
      },
    },
    xAxis: days(points.map((p) => p.date), kit),
    yAxis: { ...kit.money, scale: true },
    series: [{ type: 'line', symbol: 'none', data: points.map((p) => p.equity), itemStyle: { color: ink.bright }, lineStyle: { color: ink.bright, width: 2 }, areaStyle: under(ink) }],
  }), [points, kit, ink])

  const first = points[0]
  const last = points[points.length - 1]
  const change = points.length > 1 ? last.equity - first.equity : null
  const right = <>{menu}<ChoiceMenu ariaLabel="Period" value={span} options={SPANS} onChange={setSpan} /></>
  const help = 'What your broker reported at the end of each day: cash and open positions together. All your connected accounts are in it.'
  return (
    <Part title="Equity" help={help} right={right}>
      <LoadFailed what="your account value" error={error} onRetry={() => mutate()} stale={points.length > 0} />
      {isLoading && !data && <div className={s.toCome}><Waiting kind="chart" /></div>}
      {data && !last && <Nothing>Your broker has not reported a value in this period.</Nothing>}
      {last && (
        <Figures>
          <Figure label="Account value" value={money(last.equity)} money lead note={dateWord(last.date)} />
          {change != null && <Figure label="Change" value={fmtSignedDollar(change)} sign={change} money note={first.equity > 0 ? percent(change / first.equity, { dp: 1, signed: true }) : null} />}
          <Figure label="Cash" value={money(last.cash)} money />
          <Figure label="Open positions" value={money(last.marketValue)} money />
        </Figures>
      )}
      {points.length > 1 && <div className={s.under}><Chart option={option} money height={270} label="Account value at the end of each day" /></div>}
    </Part>
  )
}
