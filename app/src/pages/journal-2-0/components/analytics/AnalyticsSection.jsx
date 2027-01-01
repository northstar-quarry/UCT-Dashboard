/**
 * Insights, Analytics: the equity line, and under it what can be looked at more closely, each behind one row: results over
 * time, how the results are spread, the win rate as it went, options, the tax center, the public track record. A row that
 * is closed is not mounted, so its charts and its requests wait until it is opened.
 */
import { useLayoutEffect, useMemo, useState } from 'react'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import { dateWord } from '../../../../lib/journal-2-0'
import { withAlpha } from '../../../../lib/theme'
import { fmtSignedDollar } from '../../lib/calendar'
import { prettyStrategyType } from '../../lib/optionCalcs'
import tagWords from '../../lib/tagWords'
import CollapsibleSection from '../CollapsibleSection'
import Chart from './Chart'
import { axisMoney, barsOption, lineAxis, tipLines, tipMoney, useKit } from './charts'
import EquityChart from './EquityChart'
import { EXPECTANCY, factorText, hourWord, inside, noTimeText, plural, rateOf, rText, tooFew, weekdayWord } from './partWords'
import { Figure, Figures, Nothing, Part, StatTable, TradesButton } from './parts'
import s from './parts.module.css'
import TaxCenterSection from './TaxCenterSection'
import TrackRecordShareCard from './TrackRecordShareCard'
import useTradesDoor from './useTradesDoor'

export default function AnalyticsSection({ analytics }) {
  const { equity, performance, distribution, attribution, tradeCount } = analytics
  const windows = attribution?.rollingWinRate?.windows
  return (
    <>
      {equity && <EquityChart equity={equity} performance={performance} tradeCount={tradeCount} />}
      <div className={s.folds}>
        {performance && <CollapsibleSection id="performance" title="Results over time"><ResultsOverTime performance={performance} tradeCount={tradeCount} /></CollapsibleSection>}
        {distribution && <CollapsibleSection id="distribution" title="Long and short, sizes and streaks"><Spread distribution={distribution} symbols={attribution?.bySymbol} /></CollapsibleSection>}
        {windows && <CollapsibleSection id="attribution" title="Win rate over time"><RollingWinRate windows={windows} /></CollapsibleSection>}
        <OptionsFold analytics={analytics} />
        <CollapsibleSection id="taxCenter" title="Tax center"><TaxCenterSection /></CollapsibleSection>
        <CollapsibleSection id="trackRecord" title="Public track record"><TrackRecordShareCard /></CollapsibleSection>
      </div>
    </>
  )
}

/** The options row, where the member has option trades. What they came to stands in it while it is closed: open, it is the first figure under it. */
function OptionsFold({ analytics }) {
  const hidden = usePrivacyOn()   // the row's words are a string, which the mask in the stylesheet cannot reach
  const [shown, setShown] = useState(false)
  const head = analytics?.options?.headline
  if (!(analytics?.strategyCount > 0) || !head) return null
  const meta = shown ? null : [
    plural(head.count, 'trade'),
    hidden ? null : fmtSignedDollar(head.totalPnl),   // privacy: left out by usePrivacyOn
  ].filter(Boolean).join(' · ')
  return <CollapsibleSection id="options" title="Options" meta={meta}><Options options={analytics.options} onShown={setShown} /></CollapsibleSection>
}

// ── Results over time ──

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const monthOf = (key) => { const [y, m] = key.split('-'); return { name: MONTHS[Number(m) - 1], year: y } }
// Each period: its name on the axis (a year is written where it starts) and its name in the tip.
const PERIODS = {
  byDay: { label: 'By day', name: (d) => dateWord(d.date), full: (d) => dateWord(d.date) },
  byWeek: { label: 'By week', name: (d) => dateWord(d.weekStart), full: (d) => `Week of ${dateWord(d.weekStart)}` },
  byMonth: {
    label: 'By month',
    name: (d, i) => { const m = monthOf(d.month); return i === 0 || m.name === 'Jan' ? `${m.name}\n${m.year}` : m.name },
    full: (d) => { const m = monthOf(d.month); return `${m.name} ${m.year}` },
  },
  byYear: { label: 'By year', name: (d) => String(d.year), full: (d) => String(d.year) },
}
const PERIOD_OPTIONS = Object.entries(PERIODS).map(([value, p]) => ({ value, label: p.label }))

const withCount = (rows, full) => (r) => tipLines(full(r), tipMoney(r.value, { signed: true }), plural(r.n, 'trade'))

function ResultsOverTime({ performance, tradeCount }) {
  const kit = useKit()
  const [period, setPeriod] = useState('byMonth')
  const p = PERIODS[period]

  const periodOption = useMemo(() => {
    const rows = (performance[period] || []).map((d, i) => ({ name: p.name(d, i), full: p.full(d), value: d.pnl }))
    return barsOption(kit, rows, { tip: (r) => tipLines(r.full, tipMoney(r.value, { signed: true })) })
  }, [performance, period, p, kit])

  // From the first hour with a trade to the last one: a trading day has no use for 3 AM.
  const hours = useMemo(() => {
    const all = performance.hourly || []
    const used = all.filter((h) => h.tradeCount > 0).map((h) => h.hour)
    return all.filter((h) => h.hour >= Math.min(...used) && h.hour <= Math.max(...used)).map((h) => ({ name: hourWord(h.hour), value: h.pnl, n: h.tradeCount }))
  }, [performance])
  const noTime = tradeCount - hours.reduce((n, h) => n + h.n, 0)
  const weekdays = useMemo(() => (performance.dayOfWeek || []).map((d) => ({ name: d.day, value: d.pnl, n: d.tradeCount })), [performance])

  return (
    <>
      <Part title="P&L" right={<ChoiceMenu ariaLabel="Period" value={period} options={PERIOD_OPTIONS} onChange={setPeriod} />}>
        <Chart option={periodOption} money label={`P&L ${p.label.toLowerCase()}`} />
      </Part>
      <Part>
        <div className={s.pair}>
          <Part title="By weekday" hint="The day you got out"><Chart option={barsOption(kit, weekdays, { every: true, tip: withCount(weekdays, (r) => weekdayWord(r.name)) })} money height={200} label="P&L by weekday" /></Part>
          {hours.length > 0 && <Part title="By hour closed" hint="New York time"><Chart option={barsOption(kit, hours, { tip: withCount(hours, (r) => r.name) })} money height={200} label="P&L by hour closed" />{noTime > 0 && <p className={s.foot}>{noTimeText(noTime)}</p>}</Part>}
        </div>
      </Part>
    </>
  )
}

// ── How the results are spread ──

const sideColumns = (toTrades) => [
  { key: 'side', label: 'Side', cell: (r) => r.side },
  { key: 'pnl', label: 'Net P&L', main: true, money: true, bar: (r) => r.totalPnl, sign: (r) => r.totalPnl, cell: (r) => fmtSignedDollar(r.totalPnl) },   // privacy: a money column (StatTable)
  { key: 'n', label: 'Trades', cell: (r) => <TradesButton n={r.tradeCount} of={inside(r.side)} onClick={toTrades({ sides: [r.side] })} /> },
  { key: 'win', label: 'Win rate', cell: rateOf },
  { key: 'avg', label: 'Expectancy', title: EXPECTANCY, money: true, cell: (r) => fmtSignedDollar(r.avgPnl) },   // privacy: a money column (StatTable)
]

// The server names a range "$-1542-$-1197".
const RANGE = /^\$(-?[\d.]+)-\$(-?[\d.]+)$/
function rangeOf(bucket) {
  const m = RANGE.exec(bucket)
  return m ? { low: Number(m[1]), high: Number(m[2]) } : null
}

function Spread({ distribution, symbols }) {
  const kit = useKit()
  const { ink } = kit
  const { toTrades } = useTradesDoor(symbols)
  const { longVsShort, pnlBuckets, winLossStreaks } = distribution
  const sides = ['long', 'short'].filter((k) => longVsShort?.[k]?.tradeCount > 0).map((k) => ({ side: k === 'long' ? 'Long' : 'Short', ...longVsShort[k] }))

  const sizes = useMemo(() => barsOption(kit, (pnlBuckets || []).map((b) => {
    const r = rangeOf(b.bucket)
    // A range that holds zero is neither a gain nor a loss.
    const tone = !r || (r.low < 0 && r.high > 0) ? ink.text : r.high <= 0 ? ink.down : ink.up
    return { name: r ? axisMoney(r.low) : b.bucket, full: r ? `${axisMoney(r.low)} to ${axisMoney(r.high)}` : b.bucket, value: b.count, ink: tone }
  }), { axis: 'count', tip: (r) => tipLines(r.full, plural(r.value, 'trade')) }), [kit, ink, pnlBuckets])

  // How often each length of run came: 119 single runs say nothing, "three wins in a row, 8 times" does.
  const runs = useMemo(() => {
    const longest = Math.max(0, ...(winLossStreaks || []).map((r) => r.length))
    const count = (type) => Array.from({ length: longest }, (_, i) => (winLossStreaks || []).filter((r) => r.type === type && r.length === i + 1).length)
    return { longest, win: count('win'), loss: count('loss') }
  }, [winLossStreaks])
  const streaks = useMemo(() => {
    const bar = (name, data, color) => ({ name, type: 'bar', data, barMaxWidth: 16, barGap: '12%', itemStyle: { color, borderRadius: [3, 3, 0, 0] } })
    return {
      ...kit.base,
      tooltip: {
        ...kit.base.tooltip, axisPointer: { type: 'shadow', shadowStyle: { color: ink.rule } },
        formatter: (p) => { const i = p[0].dataIndex; return tipLines(`${i + 1} in a row`, `Wins: ${plural(runs.win[i], 'time')}`, `Losses: ${plural(runs.loss[i], 'time')}`) },
      },
      xAxis: { ...kit.category, data: runs.win.map((_, i) => String(i + 1)) },
      yAxis: kit.count,
      series: [bar('Wins', runs.win, ink.up), bar('Losses', runs.loss, ink.down)],
    }
  }, [runs, kit, ink])

  return (
    <>
      <Part title="Long and short">
        {sides.length ? <StatTable label="Long and short" columns={sideColumns(toTrades)} rows={sides} keyOf={(r) => r.side} countOf={(r) => r.tradeCount} /> : <Nothing>No trades with a side here.</Nothing>}
      </Part>
      <Part>
        <div className={s.pair}>
          <Part title="Trades by size of the result"><Chart option={sizes} money height={210} label="Number of trades by size of the result" /></Part>
          <Part title="Runs of wins and losses" hint={runs.longest ? 'in a row' : null}>
            {runs.longest
              ? (
                <>
                  <ul className={s.legend}><li><i data-ink="up" />Wins</li><li><i data-ink="down" />Losses</li></ul>
                  <Chart option={streaks} height={186} label="How often each run of wins or losses came" />
                </>
              )
              : <Nothing>No wins or losses to count yet.</Nothing>}
          </Part>
        </div>
      </Part>
    </>
  )
}

// ── The win rate as it went ──

function RollingWinRate({ windows }) {
  const kit = useKit()
  const { ink } = kit
  // Only the windows that have a line to draw.
  const sizes = useMemo(() => Object.keys(windows).filter((w) => windows[w]?.length > 1).sort((a, b) => a - b), [windows])
  const [picked, setPicked] = useState('20')
  const size = sizes.includes(picked) ? picked : sizes[0]
  const option = useMemo(() => {
    const line = windows[size] || []
    return {
      ...kit.base,
      tooltip: { ...kit.base.tooltip, formatter: (p) => { const d = line[p[0].dataIndex]; return tipLines(`After trade ${d.tradeIndex}`, `${Math.round(d.winRate * 100)}% of the last ${size} won`) } },
      xAxis: lineAxis(kit, line.map((d) => d.tradeIndex), (n) => `Trade ${n}`),
      yAxis: kit.share,
      series: [{ type: 'line', symbol: 'none', data: line.map((d) => d.winRate), itemStyle: { color: ink.bright }, lineStyle: { color: ink.bright, width: 2 } }],
    }
  }, [windows, size, kit, ink])
  if (!size) return <Nothing>This line starts after 11 trades.</Nothing>
  return (
    <Part title="Win rate" right={<ChoiceMenu ariaLabel="Counted over" value={size} options={sizes.map((w) => ({ value: w, label: `Last ${w} trades` }))} onChange={setPicked} />}>
      <Chart option={option} label={`Win rate of the last ${size} trades, after each trade`} />
    </Part>
  )
}

// ── Options ──

/** "Put credit spread"; a kind the Journal has no name for is its code in words. */
const strategyWords = (type) => tagWords(prettyStrategyType(type))

const kindColumns = (name) => [
  { key: 'name', label: name, cell: (r) => r.name },
  { key: 'pnl', label: 'Net P&L', main: true, money: true, bar: (r) => r.totalPnl, sign: (r) => r.totalPnl, cell: (r) => fmtSignedDollar(r.totalPnl) },   // privacy: a money column (StatTable)
  { key: 'n', label: 'Trades', cell: (r) => r.count },
  { key: 'win', label: 'Win rate', cell: rateOf },
  { key: 'r', label: 'Average R', cell: (r) => rText(r.avgR) },
]
const kindTable = (label, rows, name = 'What') => <StatTable label={label} columns={kindColumns(name)} rows={rows} keyOf={(r) => r.name} countOf={(r) => r.count} />

/** `onShown`: told while this is on the page, which is while its row is open (CollapsibleSection.jsx). */
function Options({ options, onShown }) {
  useLayoutEffect(() => { onShown(true); return () => onShown(false) }, [onShown])
  const kit = useKit()
  const { ink } = kit
  const { headline, byAssetType, byStrategyType, creditVsDebit, dteScatter } = options
  const held = useMemo(() => ({
    ...kit.base,
    grid: { ...kit.base.grid, right: 16 },
    tooltip: {
      ...kit.base.tooltip, trigger: 'item',
      formatter: (p) => { const d = dteScatter[p.dataIndex]; return tipLines(`${d.underlying} ${strategyWords(d.strategyType).toLowerCase()}`, `Held ${plural(d.daysHeld, 'day')}`, `Result ${rText(d.rMultiple)}`, tipMoney(d.pnlDollar, { signed: true })) },
    },
    xAxis: { ...kit.count, splitLine: { show: false }, axisLabel: { ...kit.count.axisLabel, alignMinLabel: 'left', alignMaxLabel: 'right', formatter: (n) => plural(n, 'day') } },
    yAxis: { ...kit.count, minInterval: 0, axisLabel: { ...kit.count.axisLabel, formatter: (v) => `${v}R` } },
    series: [{
      type: 'scatter',
      symbolSize: (v) => Math.min(24, 8 + Math.sqrt(Math.abs(v[2]) / 20)),
      data: (dteScatter || []).map((d) => ({ value: [d.daysHeld, d.rMultiple, d.pnlDollar], itemStyle: { color: withAlpha(d.rMultiple >= 0 ? ink.up : ink.down, 0.7), borderColor: ink.card, borderWidth: 1 } })),
    }],
  }), [dteScatter, kit, ink])
  const structures = [['Credit structures', creditVsDebit?.credit], ['Debit structures', creditVsDebit?.debit]].filter(([, v]) => v?.count > 0).map(([name, v]) => ({ name, ...v }))
  const assets = [['Stocks', byAssetType?.equity], ['Options', byAssetType?.options]].filter(([, v]) => v?.count > 0).map(([name, v]) => ({ name, ...v }))
  return (
    <>
      <Part>
        <Figures>
          <Figure label="Net P&L" value={fmtSignedDollar(headline.totalPnl)} sign={headline.totalPnl} money lead note={plural(headline.count, 'trade')} />
          <Figure label="Win rate" value={rateOf(headline)} few={tooFew(headline.count)} />
          <Figure label="Average R" value={rText(headline.avgR)} sign={headline.avgR} few={tooFew(headline.count)} />
          <Figure label="Profit factor" value={factorText(headline.profitFactor)} few={tooFew(headline.count)} />
        </Figures>
      </Part>
      {byStrategyType?.length > 0 && <Part title="By strategy">{kindTable('Options by strategy', byStrategyType.map((r) => ({ ...r, name: strategyWords(r.strategyType) })), 'Strategy')}</Part>}
      {(structures.length > 1 || assets.length > 1) && (
        <Part>
          <div className={s.pair}>
            {structures.length > 1 && <Part title="Credit and debit">{kindTable('Credit and debit structures', structures)}</Part>}
            {assets.length > 1 && <Part title="Stocks and options">{kindTable('Stocks and options', assets)}</Part>}
          </div>
        </Part>
      )}
      {dteScatter?.length > 0 && (
        <Part title="Days held and result" help="Each dot is one options trade: how long it was held, and its result in R. A bigger dot is a bigger result in dollars.">
          <Chart option={held} money height={260} label="Days held and result in R of each options trade" />
        </Part>
      )}
    </>
  )
}
