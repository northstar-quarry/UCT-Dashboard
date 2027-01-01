/**
 * Insights, Discipline: how often the member's trades followed the plan written before the entry, over the last 20 and the
 * last 60 closed trades. Every number is the server's (`plan_grading.discipline_record`); the words for a small sample are
 * ruling R3's (lib/sampleSize.js): under 10 "too few to judge" with the rate behind it, 10 to 24 a thin sample with its
 * range, from 25 on the rate alone. Options are counted and not graded.
 *
 * Dark behind `notebook_plan_grading_enabled`: the section is not offered while it is off.
 */
import { useState } from 'react'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import Waiting from '../../board/Waiting'
import { useDisciplineRecord } from '../../hooks/usePlanGrade'
import { WORDING } from '../../lib/sampleSize'
import LoadFailed from '../LoadFailed'
import { plural, sentence } from '../analytics/partWords'
import { Nothing, Part, StatTable } from '../analytics/parts'
import p from '../analytics/parts.module.css'
import styles from './DisciplineRecord.module.css'

const ROWS = [
  { key: 'planRate', label: 'Trades with a plan' },
  { key: 'entry', label: 'Entry kept' },
  { key: 'stop', label: 'Stop kept' },
  { key: 'size_', label: 'Size kept' },
  { key: 'target', label: 'Target reached', pick: (w) => w.target?.hitRate },
  { key: 'followedPlan', label: 'The whole plan followed' },
]
const TITLE = 'Discipline record'
const HELP = 'Each closed trade is checked against the plan you wrote before you entered it.'
const pct = (r) => (typeof r === 'number' ? `${Math.round(r * 100)}%` : '—')

/** One rate, worded by its sample (R3). Exported for the rail. */
export function RateCell({ stat }) {
  if (!stat || !stat.n) return <span className={styles.quiet}>No graded trades</span>
  const count = `${stat.k} of ${stat.n}`
  if (stat.band === 'too_few') {
    return (
      <details className={styles.reveal}>
        <summary>{sentence(WORDING.too_few)}</summary>
        <span>{pct(stat.rate)} ({count})</span>
      </details>
    )
  }
  const [low, high] = stat.range || []
  return (
    <span className={styles.rate}>
      <span>{pct(stat.rate)} <span className={styles.quiet}>({count})</span></span>
      {stat.band === 'thin' && <span className={styles.range}>{sentence(WORDING.thin)}, likely {pct(low)} to {pct(high)}</span>}
    </span>
  )
}

export default function DisciplineRecord({ accountId }) {
  const { enabled, record, error, isLoading, retry } = useDisciplineRecord(accountId)
  const [size, setSize] = useState(20)
  if (!enabled) return null
  if (isLoading && !record) return <Part title={TITLE} data-testid="discipline-loading"><Waiting kind="table" n={6} /></Part>
  if (error) return <Part title={TITLE}><LoadFailed what="your discipline record" error={error} onRetry={retry} /></Part>

  const windows = record?.windows || []
  const w = windows.find((x) => x.size === size) || windows[0]
  if (!w || !w.trades) {
    return (
      <Part title={TITLE} data-testid="discipline-record">
        <Nothing>Close a trade to start your record. Each one is checked against the plan you wrote before it.</Nothing>
      </Part>
    )
  }
  // How many trades it looks back on. Other sizes may hold share trades where this one has none, so the menu stays.
  const right = windows.length > 1 && <ChoiceMenu ariaLabel="Trades counted" value={w.size} options={windows.map((x) => ({ value: x.size, label: `Last ${x.size} trades` }))} onChange={setSize} />
  if (w.options === w.trades) {
    return (
      <Part title={TITLE} help={HELP} data-testid="discipline-record" hint={plural(w.trades, 'option trade')} right={right}>
        <Nothing>A plan is checked against share trades, and {w.trades === 1 ? 'this is an option trade' : 'all of these are option trades'}.</Nothing>
      </Part>
    )
  }
  const notes = [
    w.needsPick > 0 && `${plural(w.needsPick, 'trade')} ${w.needsPick === 1 ? 'waits for you to pick its plan' : 'wait for you to pick their plan'}.`,
    w.options > 0 && `${plural(w.options, 'option trade')} ${w.options === 1 ? 'is' : 'are'} not graded.`,
    w.target?.reachedNotTaken > 0 && `Price reached your target ${plural(w.target.reachedNotTaken, 'time')} without the exit taking it.`,
    w.editedAfterEntry > 0 && `${plural(w.editedAfterEntry, 'plan')} ${w.editedAfterEntry === 1 ? 'was' : 'were'} changed after the entry.`,
  ].filter(Boolean)
  // The trades that can be checked, and what became of them: the parts add up to the whole. Option trades are in the note alone.
  const checked = plural(w.trades - w.options, w.options ? 'share trade' : 'closed trade')
  const none = !w.planned && !w.needsPick
  const split = [`${w.planned} planned`, `${w.unplanned} not`, w.needsPick > 0 && `${w.needsPick} waiting`].filter(Boolean).join(', ')
  return (
    <Part title={TITLE} help={HELP} data-testid="discipline-record" hint={none ? checked : `${checked}: ${split}`} right={right}>
      {none && <Nothing>None of these trades had a plan. Write one before you enter, and its entry, stop, size and target are checked here.</Nothing>}
      {/* Without one plan there is nothing to check. (Until 2026-12-31 a row said "0%, thin sample" of what the sentence above says.) */}
      {w.planned > 0 && (
        <StatTable
          label={`Plan checks over the last ${w.size} closed trades`} rows={ROWS} keyOf={(r) => r.key}
          columns={[
            { key: 'check', label: 'Check', cell: (r) => r.label },
            { key: 'often', label: 'How often', main: true, cell: (r) => <RateCell stat={r.pick ? r.pick(w) : w[r.key]} /> },
          ]}
        />
      )}
      {notes.length > 0 && <p className={p.foot}>{notes.join(' ')}</p>}
    </Part>
  )
}
