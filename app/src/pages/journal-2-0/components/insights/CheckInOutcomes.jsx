/**
 * Insights, Psychology, "By check-in" (P2 Tier 3, Task 5): how a day's check-in lines up with that day's trades, by mood or
 * by focus, one row for each level the member has had (`psychology.checkIns`, made by `analytics._checkin_section`). The
 * words for a level are the server's (tests/test_analytics_checkins.py holds them to checkinWords.js).
 *
 * ⛔ LAZY ONLY. PsychologySection loads this through `lazyLeaf`, and only while `tier3Enabled()`.
 *
 * The words for a small sample are ruling R3's (lib/sampleSize.js), and they rest on `decisiveCount` (wins and losses),
 * never on the trades (ruling R-T3-T5-R4): 12 trades with 11 break-evens is a rate on ONE trade. A level without trades has
 * dashes: a zero is never shown as a measured result.
 */
import { useState } from 'react'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import { fmtSignedDollar } from '../../lib/calendar'
import { rateStat, wordStat } from '../../lib/sampleSize'
import { EXPECTANCY, plural, rateText } from '../analytics/partWords'
import { Nothing, Part, StatTable } from '../analytics/parts'
import p from '../analytics/parts.module.css'
import s from './CheckInOutcomes.module.css'

export const EMPTY_TEXT = 'Add a check-in block to your daily note to see how mood and focus line up with your trading.'
const KINDS = [{ value: 'mood', label: 'By mood' }, { value: 'focus', label: 'By focus' }]
const pct = (v) => `${Math.round(v * 100)}%`

function Rate({ r }) {
  const n = r.decisiveCount || 0
  if (r.winRate == null || !n) return '—'
  const won = Math.round(r.winRate * n)
  const { rangeText } = wordStat(rateStat(won, n), pct)
  return (
    <span className={s.rate}>
      {rateText(r.winRate, n, won)}
      {rangeText && <span className={s.range}>likely {rangeText}</span>}
    </span>
  )
}

export default function CheckInOutcomes({ checkIns }) {
  const [kind, setKind] = useState('mood')
  const days = checkIns?.checkInDays || 0
  if (!days) return <Part title="Days with a check-in"><Nothing>{EMPTY_TEXT}</Nothing></Part>
  const rows = (checkIns[kind] || []).filter((r) => r.days || r.tradeCount)
  const left = checkIns.unjoined || 0
  return (
    <Part
      title="Days with a check-in" hint={`${plural(days, 'day')}, ${plural(checkIns.joinedTrades || 0, 'trade')}`}
      help="Your trades by the mood or the focus you noted that day. A day with two check-ins takes their average."
      right={<ChoiceMenu ariaLabel="Check-in" value={kind} options={KINDS} onChange={setKind} />}
    >
      <StatTable
        label={kind === 'mood' ? 'Results by mood' : 'Results by focus'} rows={rows} keyOf={(r) => r.word}
        countOf={(r) => (r.tradeCount ? r.decisiveCount || 0 : Infinity)}
        columns={[
          { key: 'word', label: kind === 'mood' ? 'Mood' : 'Focus', cell: (r) => r.word },
          { key: 'avg', label: 'Expectancy', title: EXPECTANCY, main: true, said: true, money: true, bar: (r) => r.avgPnl, sign: (r) => r.avgPnl, cell: (r) => (r.avgPnl == null ? '—' : fmtSignedDollar(r.avgPnl)) }, // privacy: a money column (StatTable)
          { key: 'days', label: 'Days', cell: (r) => r.days || 0 },
          { key: 'n', label: 'Trades', cell: (r) => r.tradeCount || 0 },
          { key: 'rate', label: 'Win rate', cell: (r) => <Rate r={r} /> },
        ]}
      />
      {left > 0 && <p className={p.foot}>{plural(left, 'trade has', 'trades have')} no trading day, so {left === 1 ? 'it is' : 'they are'} left out.</p>}
    </Part>
  )
}
