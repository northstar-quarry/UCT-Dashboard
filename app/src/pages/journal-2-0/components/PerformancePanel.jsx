/**
 * Account balance: a connected account with its return, freed from deposits and withdrawals. The member chooses how the
 * return is counted and over which time; a triangle on the line is money in or out; what the broker booked (deposits,
 * dividends, fees) is folded away under it. `menu`: the choice of line, from the equity chart this is part of.
 */
import { useMemo, useState } from 'react'
import { dateWord, effectiveBrokerCash, money, moneySigned } from '../../../lib/journal-2-0'
import { withAlpha } from '../../../lib/theme'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import UIcon from '../../../components/ui/UIcon'
import Waiting from '../board/Waiting'
import useJ2BrokerPerformance from '../hooks/useJ2BrokerPerformance'
import tagWords from '../lib/tagWords'
import Chart from './analytics/Chart'
import { lineAxis, tipLines, tipMoney, useKit } from './analytics/charts'
import { plural } from './analytics/partWords'
import { Figure, Figures, Nothing, Part, StatTable } from './analytics/parts'
import s from './analytics/parts.module.css'
import LoadFailed from './LoadFailed'

const METRICS = {
  twr: { label: 'Time-weighted', field: 'timeWeighted' },
  mwr: { label: 'Money-weighted', field: 'moneyWeighted' },
  simple: { label: 'Simple', field: 'simple' },
  dollar: { label: 'In dollars', field: 'dollarPnl', money: true },
}
const PERIODS = [['1W', '1 week'], ['1M', '1 month'], ['3M', '3 months'], ['YTD', 'This year'], ['1Y', '1 year'], ['ALL', 'All time']]
const options = (pairs) => pairs.map(([value, label]) => ({ value, label }))
const PREF_KEY = 'j2_perf_metric'
const TX_PREF_KEY = 'j2_perf_tx_open'
const read = (key) => { try { return window.localStorage.getItem(key) } catch { return null } }
const keep = (key, value) => { try { window.localStorage.setItem(key, value) } catch { /* it holds until the page is left */ } }

const share = (v) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`)

const FLOWS = [
  { key: 'type', label: 'What', cell: (f) => tagWords(f.type) },
  { key: 'date', label: 'Date', cell: (f) => dateWord(f.date) },
  { key: 'amount', label: 'Amount', main: true, money: true, sign: (f) => f.amount, cell: (f) => moneySigned(f.amount) },   // privacy: a money column (StatTable)
]

export default function PerformancePanel({ accountId, account, menu = null }) {
  const kit = useKit()
  const { ink } = kit
  const [metric, setMetric] = useState(() => (METRICS[read(PREF_KEY)] ? read(PREF_KEY) : 'twr'))
  const [period, setPeriod] = useState('ALL')
  const [open, setOpen] = useState(() => read(TX_PREF_KEY) === '1')
  const { data, isLoading, error, refresh } = useJ2BrokerPerformance(accountId, period)
  const active = METRICS[metric]
  const flows = useMemo(() => data?.flows || [], [data])

  const option = useMemo(() => {
    const line = data?.equitySeries || []
    const at = Object.fromEntries(line.map((p) => [p.date, p.value]))
    const moved = flows.filter((f) => f.isExternal && at[f.date] != null)
    return {
      ...kit.base,
      tooltip: {
        ...kit.base.tooltip,
        formatter: (params) => {
          const p = line[params[0].dataIndex]
          return tipLines(dateWord(p.date), `Balance ${tipMoney(p.value)}`, ...moved.filter((f) => f.date === p.date).map((f) => `${tagWords(f.type)} ${tipMoney(f.amount, { signed: true })}`))
        },
      },
      xAxis: lineAxis(kit, line.map((p) => p.date), (d) => dateWord(d)),
      yAxis: { ...kit.money, scale: true },
      series: [{
        type: 'line', symbol: 'none', data: line.map((p) => p.value), itemStyle: { color: ink.bright },
        lineStyle: { color: ink.bright, width: 2 }, areaStyle: { color: withAlpha(ink.bright, 0.07) },
        markPoint: {
          symbol: 'triangle', symbolSize: 9, label: { show: false }, itemStyle: { color: ink.text },
          data: moved.map((f) => ({ xAxis: f.date, yAxis: at[f.date], symbolRotate: f.amount >= 0 ? 0 : 180, symbolOffset: [0, f.amount >= 0 ? 10 : -10] })),
        },
      }],
    }
  }, [data, flows, kit, ink])

  const right = (
    <>
      {menu}
      <ChoiceMenu ariaLabel="Return" value={metric} options={options(Object.entries(METRICS).map(([k, m]) => [k, m.label]))} onChange={(k) => { setMetric(k); keep(PREF_KEY, k) }} />
      <ChoiceMenu ariaLabel="Period" value={period} options={options(PERIODS)} onChange={setPeriod} />
    </>
  )
  const help = 'Cash and open positions together, marked to the market. A triangle on the line is a deposit or a withdrawal; neither counts as a result.'
  if (!data) {
    return (
      <Part title="Equity" help={help} right={right}>
        {error ? <LoadFailed what="your account balance" error={error} onRetry={refresh} /> : isLoading ? <div className={s.toCome}><Waiting kind="chart" /></div> : null}
      </Part>
    )
  }

  const value = data[active.field]
  // The cash after today's fills when the server knows it, else the broker's last word.
  const cash = effectiveBrokerCash(account)
  const from = PERIODS.find(([k]) => k === period)[1].toLowerCase()
  const reported = (data.equitySeries || []).length > 0
  const now = account?.brokerBuyingPower != null || cash != null      // what the account has today, whatever the period holds
  return (
    <Part title="Equity" help={help} hint={data.estimated ? 'Some of the history is estimated' : null} right={right}>
      <LoadFailed what="your account balance" error={error} onRetry={refresh} stale />
      {!reported && <Nothing>Your broker has not reported a value in this period.</Nothing>}
      {(reported || now) && <Figures>
        {reported && (active.money
          ? <Figure label={`Result, ${from}`} value={moneySigned(value)} sign={value} money lead />
          : <Figure label={`Return, ${from}`} value={share(value)} sign={value} lead />)}
        {reported && !active.money && <Figure label="Result" value={moneySigned(data.dollarPnl)} sign={data.dollarPnl} money />}
        {account?.brokerBuyingPower != null && <Figure label="Buying power" value={money(account.brokerBuyingPower)} money />}
        {now && <Figure label="Margin used" value={money(cash < 0 ? -cash : 0)} money />}
      </Figures>}
      {reported && <div className={s.under}><Chart option={option} money height={270} label="Account balance" /></div>}

      <button type="button" className={s.quiet} aria-expanded={open} onClick={() => { setOpen(!open); keep(TX_PREF_KEY, open ? '0' : '1') }}>
        <UIcon name={open ? 'chevronDown' : 'chevronRight'} size={12} gold={false} />
        Deposits, dividends and fees
      </button>
      {open && (
        <div className={s.under}>
          <Figures>
            <Figure label="Net deposits" value={money(data.netDeposits)} money />
            <Figure label="Net withdrawals" value={money(Math.abs(data.netWithdrawals || 0))} money />
            <Figure label="Dividends" value={money(data.dividends)} money />
            <Figure label="Interest" value={moneySigned(data.interest)} sign={data.interest} money />
            <Figure label="Fees" value={moneySigned(data.fees)} sign={data.fees} money />
          </Figures>
          {flows.length > 0
            ? <div className={s.under}><StatTable label={plural(flows.length, 'transaction')} columns={FLOWS} rows={flows.map((f, i) => ({ ...f, i }))} keyOf={(f) => f.i} /></div>
            : <p className={s.foot}>No money moved in or out in this period.</p>}
        </div>
      )}
    </Part>
  )
}
