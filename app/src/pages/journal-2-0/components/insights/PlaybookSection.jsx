/**
 * Insights, Playbook: how each setup did, one row to a setup, and under it the symbols that made and lost the most.
 *
 *   - The number under "Trades" opens those trades in the journal, for a setup and for a symbol (analytics/useTradesDoor.js).
 *   - Closed trades without a setup are in no row: how many they are stands under the rows, with the way to give them one.
 *   - "Details" opens My Playbook at that setup: ranges, the trades behind every number, what was written before them.
 *   - Exit efficiency shows only where at least 10 trades and 90% of the setup's trades were analysed, as on Exit quality,
 *     so the two pages never disagree. Rule adherence is ticked by hand, so there the 10 trades are enough.
 *   - The per-setup figures are kept per account. With all accounts chosen the rows come from the page's own answer.
 */
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import Waiting from '../../board/Waiting'
import { useFeatureFlag } from '../../featureFlags'
import useJ2Playbook from '../../hooks/useJ2Playbook'
import useScope from '../../hooks/useScope'
import { fmtSignedDollar } from '../../lib/calendar'
import { PLAYBOOK_PATH, playbookEnabled } from '../../lib/myPlaybookLink'
import { RouteLanding } from '../../lib/routeFocus'
import { TOO_FEW_BELOW } from '../../lib/sampleSize'
import LoadFailed from '../LoadFailed'
import { EXPECTANCY, factorText, giveSetup, noSetupText, plural, rateOf, rateWithCount, rText, tooFew, withoutSetup } from '../analytics/partWords'
import { Nothing, Part, StatTable, TradesButton } from '../analytics/parts'
import p from '../analytics/parts.module.css'
import useTradesDoor from '../analytics/useTradesDoor'
import styles from './PlaybookSection.module.css'

const MIN_COVERAGE = 0.9
const exitShown = (r) => {
  const { eligible = 0, computed = 0 } = r.exitEffCoverage || {}
  return computed >= TOO_FEW_BELOW && eligible > 0 && computed / eligible >= MIN_COVERAGE
}
const rulesShown = (r) => (r.adherenceCoverage?.computed ?? 0) >= TOO_FEW_BELOW

const SORTS = [['pnl', 'Highest net P&L'], ['trades', 'Most trades'], ['win', 'Highest win rate']].map(([value, label]) => ({ value, label }))
const sorted = (rows, by, pnlOf) => [...rows].sort((a, b) => {
  if (by === 'trades') return b.tradeCount - a.tradeCount
  // A rate that stands on too few trades to judge goes after the ones that can be judged.
  if (by === 'win') return tooFew(a.tradeCount) - tooFew(b.tradeCount) || (b.winRate ?? -1) - (a.winRate ?? -1)
  return pnlOf(b) - pnlOf(a)
})
const pnlOfSetup = (r) => r.totalPnlDollar ?? r.totalPnl ?? 0
const pnlOfSymbol = (r) => r.totalPnl

export default function PlaybookSection({ analytics = null }) {
  const { apiParams } = useScope()
  const { stats, isLoading, error, allAccounts, refresh } = useJ2Playbook(apiParams)
  const { open: openTrades, all: closedTrades } = useTradesDoor()
  const rulesOn = useFeatureFlag('adherence')
  const [by, setBy] = useState('pnl')
  const doorOn = playbookEnabled()

  const bySetup = analytics?.attribution?.bySetup
  const all = useMemo(() => (allAccounts ? bySetup || [] : stats), [allAccounts, bySetup, stats])
  const rows = useMemo(() => sorted(all, by, pnlOfSetup), [all, by])

  // A column nobody has a figure for is left out: eight dashes under a heading say nothing.
  const columns = useMemo(() => {
    const first = rows[0]?.setup
    return [
      { key: 'setup', label: 'Setup', cell: (r) => r.setup },
      { key: 'pnl', label: 'Net P&L', main: true, money: true, bar: pnlOfSetup, sign: pnlOfSetup, cell: (r) => fmtSignedDollar(pnlOfSetup(r)) },   // privacy: a money column (StatTable)
      { key: 'trades', label: 'Trades', cell: (r) => <TradesButton n={r.tradeCount} of={r.setup} onClick={() => openTrades({ setups: [r.setup] })} /> },
      { key: 'win', label: 'Win rate', cell: rateWithCount },
      { key: 'r', label: 'Average R', extra: doorOn, cell: (r) => rText(r.avgR) },
      rows.some((r) => r.expectancy != null) && { key: 'exp', label: 'Expectancy', title: EXPECTANCY, money: true, extra: doorOn, cell: (r) => fmtSignedDollar(r.expectancy) },   // privacy: a money column (StatTable)
      rows.some((r) => r.profitFactor != null) && { key: 'pf', label: 'Profit factor', extra: doorOn, cell: (r) => factorText(r.profitFactor) },
      rows.some(exitShown) && { key: 'exit', label: 'Exit efficiency', cell: (r) => (exitShown(r) ? `${Math.round(r.exitEfficiency * 100)}%` : '—') },
      rulesOn && rows.some(rulesShown) && { key: 'rules', label: 'Rules kept', cell: (r) => (rulesShown(r) ? `${Math.round(r.adherence * 100)}%` : '—') },
      rows.some((r) => r.lastFive?.length) && { key: 'last', label: 'Last 5', extra: doorOn, cell: (r) => <LastFive results={r.lastFive} /> },
      doorOn && {
        key: 'door', label: 'Details', blank: true,
        cell: (r) => (
          <Link className={styles.details} to={`${PLAYBOOK_PATH}?setup=${encodeURIComponent(r.setup)}`} aria-label={`Details of ${r.setup}`} data-testid={r.setup === first ? 'open-my-playbook' : undefined}>Details</Link>
        ),
      },
    ].filter(Boolean)
  }, [rows, rulesOn, doorOn, openTrades])

  // Where a move to Insights puts the keyboard: the door to My Playbook follows it (lib/routeFocus.jsx).
  const landing = doorOn ? <RouteLanding title="Insights, Playbook" /> : null
  const toPlaybook = doorOn ? <Link className={p.quiet} to={PLAYBOOK_PATH} data-testid="open-my-playbook">Open My Playbook</Link> : null
  const waiting = isLoading && !stats.length
  const none = withoutSetup(analytics)
  return (
    <>
      <Part
        title="By setup"
        help="Each setup you tagged, with what it made or lost. The number under Trades opens those trades. Details shows the trades behind every figure and what you wrote before them."
        right={rows.length > 2 ? <ChoiceMenu ariaLabel="Sort setups by" value={by} options={SORTS} onChange={setBy} /> : null}
      >
        <LoadFailed what="your playbook" error={error} onRetry={refresh} stale={stats.length > 0} />
        {waiting && <Waiting kind="table" />}
        {rows.length > 0 && <>{landing}<StatTable label="Results by setup" columns={columns} rows={rows} keyOf={(r) => r.setup} countOf={(r) => r.tradeCount} lineOf={rulesOn ? rulesNote : undefined} /></>}
        {!rows.length && !waiting && !error && (
          <>{landing}<Nothing action={toPlaybook}>{allAccounts && !analytics ? 'Choose one account to see your setups.' : 'No setups yet. Give your trades a setup and this shows how each one did.'}</Nothing></>
        )}
        {rows.length > 0 && none > 0 && <p className={p.foot}>{noSetupText(none)} <Link className={p.inline} to={closedTrades}>{giveSetup(none)}</Link></p>}
        {allAccounts && rows.length > 0 && <p className={styles.note}>Choose one account to see expectancy, profit factor and the last five trades too.</p>}
      </Part>
      <BySymbol symbols={analytics?.attribution?.bySymbol} openTrades={openTrades} />
    </>
  )
}

// What keeping the rules was worth, only where there are trades on both sides of it.
function rulesNote(r) {
  const { adhered, notAdhered } = r.adherenceVsExpectancy || {}
  if (!(adhered?.n > 0 && notAdhered?.n > 0) || adhered.expectancy == null || notAdhered.expectancy == null) return null
  return (
    <>
      Rules kept: <span data-private>{fmtSignedDollar(adhered.expectancy)}</span> a trade ({adhered.n}). Broken: <span data-private>{fmtSignedDollar(notAdhered.expectancy)}</span> ({notAdhered.n}).
    </>
  )
}

const RESULT = { W: 'win', L: 'loss', B: 'breakeven' }

function LastFive({ results }) {
  if (!results?.length) return '—'
  return (
    <span className={styles.last}>
      <span className="sr-only">{results.map((x) => RESULT[x] || x).join(', ')}</span>
      {results.map((x, i) => <span key={i} data-result={x} aria-hidden="true">{x}</span>)}
    </span>
  )
}

// ── By symbol ──

const symbolColumns = (openTrades) => [
  { key: 'symbol', label: 'Symbol', cell: (r) => r.symbol },
  { key: 'pnl', label: 'Net P&L', main: true, money: true, bar: pnlOfSymbol, sign: pnlOfSymbol, cell: (r) => fmtSignedDollar(r.totalPnl) },   // privacy: a money column (StatTable)
  { key: 'n', label: 'Trades', cell: (r) => <TradesButton n={r.tradeCount} of={r.symbol} onClick={() => openTrades({ symbol: r.symbol })} /> },
  { key: 'win', label: 'Win rate', cell: rateOf },
  { key: 'avg', label: 'Expectancy', title: EXPECTANCY, money: true, cell: (r) => fmtSignedDollar(r.avgPnl) },   // privacy: a money column (StatTable)
]
const SHORT = 3      // the columns of the two lists beside each other: the symbol, its result and its trades
const ENDS = 5

function BySymbol({ symbols, openTrades }) {
  const [all, setAll] = useState(false)
  const [by, setBy] = useState('pnl')
  const rows = useMemo(() => sorted(symbols || [], all ? by : 'pnl', pnlOfSymbol), [symbols, all, by])
  // Both ends on one scale, so a bar in one list compares with a bar in the other.
  const scale = useMemo(() => rows.map(pnlOfSymbol), [rows])
  const columns = useMemo(() => symbolColumns(openTrades), [openTrades])
  if (!rows.length) return null
  const many = rows.length > 2 * ENDS
  const table = (label, some, of = columns) => <StatTable label={label} columns={of} rows={some} keyOf={(r) => r.symbol} scale={scale} countOf={of === columns ? (r) => r.tradeCount : undefined} />
  if (!many || all) {
    return (
      <Part title="By symbol" right={(
        <>
          {rows.length > 2 && many && <ChoiceMenu ariaLabel="Sort symbols by" value={by} options={SORTS} onChange={setBy} />}
          {many && <button type="button" className={p.btn} onClick={() => setAll(false)}>Show fewer</button>}
        </>
      )}>
        {table('Results by symbol', rows)}
      </Part>
    )
  }
  return (
    <Part title="By symbol" right={<button type="button" className={p.btn} onClick={() => setAll(true)}>Show all {plural(rows.length, 'symbol')}</button>}>
      <div className={p.pair}>
        <div><h4 className={styles.end}>Highest result</h4>{table('Symbols with the highest result', rows.slice(0, ENDS), columns.slice(0, SHORT))}</div>
        <div><h4 className={styles.end}>Lowest result</h4>{table('Symbols with the lowest result', rows.slice(-ENDS).reverse(), columns.slice(0, SHORT))}</div>
      </div>
    </Part>
  )
}
