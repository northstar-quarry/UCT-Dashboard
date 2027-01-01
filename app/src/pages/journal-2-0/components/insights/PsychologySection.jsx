/**
 * Insights, Psychology: what the member's own words about a trade say about the result (`psychology` of GET
 * /api/j2/analytics): how it felt, what went wrong and what that cost, and the same symbol bought back right after a loss.
 * Under them the member's rules and what each changed, and the days' check-ins.
 *
 *   - Feelings and mistakes need tags. Without any, one line says so, with the button that starts tagging. Only a share trade
 *     can carry one: a member with option trades alone reads that, and has nothing to press.
 *   - A quick re-entry needs the time of the trades. Where most carry only a date, it says that and never "none".
 *   - A re-entry marked as not revenge is remembered on this computer (`uct.j2.revengeDismissed`) and can be brought back.
 */
import { Component, Suspense, useState } from 'react'
import { useSWRConfig } from 'swr'
import { fmtSignedDollar } from '../../lib/calendar'
import { journalStylesEnabled } from '../../lib/journalStylesFlag'
import { lazyLeaf } from '../../lib/lazyChunk'
import tagWords from '../../lib/tagWords'
import { tier3Enabled } from '../../lib/tier3Flag'
import { EXPECTANCY, plural, rateOf } from '../analytics/partWords'
import { Figure, Figures, Nothing, Part, StatTable } from '../analytics/parts'
import p from '../analytics/parts.module.css'
import RapidTagFlow from '../psychology/RapidTagFlow'
import MakeRuleButton from './MakeRuleButton'
import MyRulesList from './MyRulesList'

// Each is its own chunk behind a boundary that draws nothing: a part that cannot load is left out, the rest stands.
// ⛔ Never `lazyChunk` here: its second failure reloads the page.
const RuleBeforeAfterCard = lazyLeaf(() => import('./RuleBeforeAfterCard'))
const CheckInOutcomes = lazyLeaf(() => import('./CheckInOutcomes'))
class QuietBoundary extends Component {
  constructor(props) { super(props); this.state = { failed: false } }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? null : this.props.children }
}

const DISMISS_KEY = 'uct.j2.revengeDismissed'
// Below this share of trades with a real time, a fast re-entry cannot be told from one a day later.
const TIMED_ENOUGH = 0.2

function remembered() {
  try {
    const list = JSON.parse(window.localStorage.getItem(DISMISS_KEY) || '[]')
    return Array.isArray(list) ? list : []
  } catch { return [] }
}
function remember(list) {
  try { window.localStorage.setItem(DISMISS_KEY, JSON.stringify(list)) } catch { /* it holds until the page is left */ }
}

export default function PsychologySection({ analytics, accountId }) {
  const [tagging, setTagging] = useState(false)
  const { mutate } = useSWRConfig()
  const psy = analytics?.psychology || {}
  const tagged = (psy.taggedTradeCount || 0) > 0
  const mistakes = psy.costOfMistakes?.byMistake || []
  const onlyOptions = analytics?.shareTradeCount === 0 && analytics?.strategyCount > 0
  const tagButton = <button type="button" className={p.btn} data-main={!tagged || undefined} onClick={() => setTagging(true)}>{tagged ? 'Tag trades' : 'Tag my last 20 trades'}</button>
  const done = () => {
    mutate((key) => typeof key === 'string' && key.startsWith('/api/j2/analytics'))
    setTagging(false)
  }
  return (
    <>
      {tagged
        ? (
          <>
            <Feelings rows={psy.emotionOutcomes || []} right={tagButton} />
            <Mistakes total={psy.costOfMistakes?.total ?? 0} rows={mistakes} accountId={accountId} />
          </>
        )
        : (
          <Part title="Feelings and mistakes">
            {onlyOptions
              ? <Nothing>Feelings and mistakes are kept with share trades, and {analytics.strategyCount === 1 ? 'this is an option trade' : 'all of these are option trades'}.</Nothing>
              : <Nothing action={tagButton}>Say how a trade felt and what went wrong with it, and this shows what each of them costs you. It takes about two minutes.</Nothing>}
          </Part>
        )}
      <Reentries revenge={psy.revenge} />
      <MyRulesList accountId={accountId} fromMistakes={mistakes.length > 0} />
      {journalStylesEnabled() && accountId && <QuietBoundary><Suspense fallback={null}><RuleBeforeAfterCard accountId={accountId} /></Suspense></QuietBoundary>}
      {tier3Enabled() && <QuietBoundary><Suspense fallback={null}><CheckInOutcomes checkIns={psy.checkIns} /></Suspense></QuietBoundary>}
      {tagging && <RapidTagFlow open onClose={() => setTagging(false)} onComplete={done} />}
    </>
  )
}

const byResult = (a, b) => (b.avgPnl ?? -Infinity) - (a.avgPnl ?? -Infinity)

function Feelings({ rows, right }) {
  return (
    <Part title="How trades felt" help="Expectancy is what an average trade made, after fees, here for each feeling you tagged. A trade with two feelings counts for both." right={right}>
      {rows.length
        ? (
          <StatTable
            label="Results by feeling" rows={[...rows].sort(byResult)} keyOf={(r) => r.emotion} countOf={(r) => r.tradeCount || 0}
            columns={[
              { key: 'name', label: 'Feeling', cell: (r) => tagWords(r.emotion) },
              { key: 'avg', label: 'Expectancy', title: EXPECTANCY, main: true, said: true, money: true, bar: (r) => r.avgPnl, sign: (r) => r.avgPnl, cell: (r) => (r.avgPnl == null ? '—' : fmtSignedDollar(r.avgPnl)) }, // privacy: a money column (StatTable)
              { key: 'n', label: 'Trades', cell: (r) => r.tradeCount || 0 },
              { key: 'rate', label: 'Win rate', cell: rateOf },
            ]}
          />
        )
        : <Nothing>No feelings tagged yet. Tag how a trade felt, and this shows which feelings pay you and which cost you.</Nothing>}
    </Part>
  )
}

function Mistakes({ total, rows, accountId }) {
  return (
    <Part title="What mistakes cost" help="The result, after fees, of every trade with a mistake on it. A trade with two mistakes counts for both, and once in the sum.">
      {rows.length
        ? (
          <>
            <Figures><Figure label="All trades with a mistake" value={fmtSignedDollar(total)} sign={total} money lead /></Figures>
            <div className={p.under}>
              <StatTable
                label="Results by mistake" rows={rows} keyOf={(r) => r.mistake}
                columns={[
                  { key: 'name', label: 'Mistake', cell: (r) => tagWords(r.mistake) },
                  { key: 'sum', label: 'Net P&L', main: true, money: true, bar: (r) => r.total, sign: (r) => r.total, cell: (r) => fmtSignedDollar(r.total || 0) }, // privacy: a money column (StatTable)
                  { key: 'n', label: 'Trades', cell: (r) => r.count },
                  { key: 'rule', label: 'Rule', blank: true, cell: (r) => <MakeRuleButton mistake={r.mistake} count={r.count} total={r.total || 0} accountId={accountId} /> },
                ]}
              />
            </div>
          </>
        )
        : <Nothing>No mistakes tagged yet. Tag what went wrong with a trade, and this adds up what each mistake costs you.</Nothing>}
    </Part>
  )
}

function Reentries({ revenge }) {
  const [dismissed, setDismissed] = useState(remembered)
  const keep = (list) => { setDismissed(list); remember(list) }
  const flags = Array.isArray(revenge?.flags) ? revenge.flags : []
  const open = flags.filter((f) => !dismissed.includes(f.pairKey))
  const away = flags.filter((f) => dismissed.includes(f.pairKey))
  const { timed = 0, total = 0 } = revenge?.timeComponentCoverage || {}
  if (!total && !flags.length) return null
  const onlyDates = timed === 0 || timed / total < TIMED_ENOUGH
  return (
    <Part title="Back in right after a loss" help="The same symbol again within an hour of a loss on it: often a trade out of anger. Not every one is. Mark the ones that were not.">
      {open.length > 0 && (
        <StatTable
          label="Quick re-entries after a loss" rows={open} keyOf={(f) => f.pairKey}
          columns={[
            { key: 'symbol', label: 'Symbol', cell: (f) => f.symbol },
            { key: 'gap', label: 'Time since the loss', main: true, cell: (f) => `${Math.round(f.minutesApart)} min` },
            { key: 'mark', label: 'Mark', blank: true, cell: (f) => <button type="button" className={p.quiet} aria-label={`Not revenge: ${f.symbol}, ${Math.round(f.minutesApart)} minutes after a loss`} onClick={() => keep([...dismissed, f.pairKey])}>Not revenge</button> },
          ]}
        />
      )}
      {!open.length && (
        <Nothing>
          {flags.length ? 'None left.' : onlyDates
            ? 'This needs the time of your entries and exits, and most of your trades have only a date.'
            : 'None found.'}
        </Nothing>
      )}
      {away.length > 0 && (
        <p className={p.foot}>
          {plural(away.length, 're-entry', 're-entries')} marked as not revenge.{' '}
          <button type="button" className={p.inline} onClick={() => keep(dismissed.filter((k) => !away.some((f) => f.pairKey === k)))}>Show {away.length === 1 ? 'it' : 'them'} again</button>
        </p>
      )}
    </Part>
  )
}
