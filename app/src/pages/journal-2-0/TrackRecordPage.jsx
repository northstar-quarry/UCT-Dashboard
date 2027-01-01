/**
 * TrackRecordPage — the far end of a public track-record link (Insights, Analytics, Public track record).
 *
 * OUTSIDE AuthGuard on purpose (a link that only opens for people who already have an account is not sharing); the token is
 * the credential, and `GET /api/j2/public/track-record/{token}` answers unknown, revoked and switched-off tokens with the
 * same 404. Route path derives from lib/trackRecordLink.js — one authority, as the screener's and the Notebook's links do.
 *
 * Every number comes from the server's one pipeline (owner decision: stats + dollars + recent trades); this page adds
 * nothing and hides nothing. It says how many of the trades a broker reported, and claims no more than that: the others were
 * typed in or imported by the member.
 */
import { useMemo } from 'react'
import { useParams } from 'react-router-dom'
import { dateWord, moneySigned, percent, rMultiple } from '../../lib/journal-2-0'
import { withAlpha } from '../../lib/theme'
import Chart from './components/analytics/Chart'
import { lineAxis, tipLines, tipMoney, useKit } from './components/analytics/charts'
import { plural } from './components/analytics/partWords'
import { Figure, Figures, Part, StatTable } from './components/analytics/parts'
import parts from './components/analytics/parts.module.css'
import PublicPage from './public/PublicPage'
import usePublicRead from './public/usePublicRead'
import page from './SharedNotePage.module.css'
import styles from './TrackRecordPage.module.css'

const GONE = {
  title: 'This link is no longer available', why: 'The track record was turned off, or its link was replaced.', testId: 'track-record-gone',
}
const ratio = (v) => (v == null ? '—' : Number(v).toFixed(2))
const share = (v, opts) => (v == null ? '—' : percent(v, { dp: 1, ...opts }))

const COLUMNS = [
  { key: 'symbol', label: 'Symbol', cell: (t) => t.symbol },
  { key: 'net', label: 'Net P&L', main: true, money: true, cell: (t) => (t.netPnl == null ? '—' : moneySigned(t.netPnl)), sign: (t) => t.netPnl },
  { key: 'side', label: 'Side', cell: (t) => t.side || '—' },
  { key: 'day', label: 'Closed', cell: (t) => dateWord(t.date) },
  { key: 'r', label: 'R', cell: (t) => (t.rMultiple == null ? '—' : rMultiple(t.rMultiple)) },
]

/** "248 closed trades on 198 days, 12 of them option trades. 180 of them came from a connected broker." A page that its member shared as
 *  one of share trades says "236 closed share trades": the server leaves the others out (public_profile.py). */
function madeOf({ tradeCount: n = 0, tradingDays: days, brokerTradeCount: fromBroker = 0, optionTradeCount: options = 0 }, both) {
  const some = both && options > 0
  const kinds = !some ? '' : options >= n ? (n === 1 ? ', an option trade' : ', all of them option trades') : `, ${options} of them ${options === 1 ? 'an option trade' : 'option trades'}`
  const trades = `${plural(n, both ? 'closed trade' : 'closed share trade')}${days ? ` on ${plural(days, 'day')}` : ''}${kinds}.`
  if (!n || !fromBroker) return trades
  if (fromBroker >= n) return `${trades} ${n === 1 ? 'It' : 'All of them'} came from a connected broker.`
  return `${trades} ${fromBroker} of ${some ? `the ${n}` : 'them'} came from a connected broker.`
}

export default function TrackRecordPage() {
  const { token } = useParams()
  const read = usePublicRead(`/api/j2/public/track-record/${encodeURIComponent(token || '')}`)
  const name = read.body?.displayName || 'UCT Trader'
  return (
    <PublicPage read={read} gone={GONE} title={`${name}, track record`} made="Kept in" testId="track-record">
      <TrackRecord name={name} data={read.body} />
    </PublicPage>
  )
}

function TrackRecord({ name, data }) {
  const s = data.stats || {}
  const trades = data.recentTrades || []
  return (
    <div className={styles.column}>
      <h1 className={`${page.title} ${styles.title}`}>{name}</h1>
      <p className={styles.sub}>Track record. {madeOf(s, data.optionsCounted === true)}</p>
      <div className={styles.card}>
        <Part>
          <Figures>
            <Figure label="Net P&L" value={s.totalPnl == null ? '—' : moneySigned(s.totalPnl)} sign={s.totalPnl} money lead />
            <Figure label="Win rate" value={share(s.winRate)} />
            <Figure label="Average win" value={s.avgWin == null ? '—' : moneySigned(s.avgWin)} sign={s.avgWin} money />
            <Figure label="Average loss" value={s.avgLoss == null ? '—' : moneySigned(-Math.abs(s.avgLoss))} sign={s.avgLoss == null ? null : -1} money />
            <Figure label="Payoff ratio" value={ratio(s.payoff)} />
            <Figure label="Profitable days" value={share(s.profitableDayPct)} />
            <Figure label="Max drawdown" value={share(s.maxDrawdownPct)} sign={s.maxDrawdownPct} />
            <Figure label="Return in a year" value={share(s.annualizedReturn, { signed: true })} sign={s.annualizedReturn} />
            <Figure label="Sharpe" value={ratio(s.sharpe)} />
          </Figures>
          <Equity curve={data.curve || []} />
        </Part>
        {trades.length > 0 && (
          <Part title="Recent trades" hint="Newest first, after fees">
            <StatTable label="Recent trades" columns={COLUMNS} rows={trades.map((t, i) => ({ ...t, id: `${t.symbol}-${t.date}-${i}` }))} keyOf={(t) => t.id} />
          </Part>
        )}
      </div>
    </div>
  )
}

function Equity({ curve }) {
  const kit = useKit()
  const option = useMemo(() => ({
    ...kit.base,
    tooltip: { ...kit.base.tooltip, formatter: ([at]) => tipLines(dateWord(curve[at.dataIndex].date), `Balance ${tipMoney(curve[at.dataIndex].equity)}`) },
    xAxis: lineAxis(kit, curve.map((d) => d.date), (d) => dateWord(d)),
    yAxis: { ...kit.money, scale: true },
    series: [{
      type: 'line', name: 'Balance', symbol: 'none', data: curve.map((d) => d.equity), itemStyle: { color: kit.ink.bright },
      lineStyle: { color: kit.ink.bright, width: 2 }, areaStyle: { color: withAlpha(kit.ink.bright, 0.07) },
    }],
  }), [kit, curve])
  if (curve.length < 2) return null
  return (
    <div className={parts.under}>
      <Chart option={option} height={240} money label={`Balance after each closed trade, ${dateWord(curve[0].date)} to ${dateWord(curve[curve.length - 1].date)}`} />
    </div>
  )
}
