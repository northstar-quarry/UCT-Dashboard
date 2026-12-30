/**
 * Insights, Compass verdicts: how the trades turned out that a member checked with Compass before the entry (GET
 * /accounts/{id}/verdict-scorecard, with the page's filters). Go and Hold count the trades taken, Skip the ones taken
 * against it, with a word for the ones left alone.
 *
 * It is kept per account. Where no trade carries a verdict it says how one gets there, never a row of zeros.
 */
import LoadFailed from '../LoadFailed'
import Waiting from '../../board/Waiting'
import useVerdictScorecard from '../../hooks/useVerdictScorecard'
import { fmtSignedDollar } from '../../lib/calendar'
import { plural, rateText, rText, toneOf } from '../analytics/partWords'
import { Nothing, Part, StatTable } from '../analytics/parts'
import p from '../analytics/parts.module.css'

const VERDICTS = { GO: 'Go', HOLD: 'Hold', SKIP: 'Skip' }
const NOTES = { SKIP: 'Taken against the verdict' }
const lostWords = (n, lost) => (n === 1 ? (lost ? 'It lost' : 'It did not lose') : `${lost === n ? 'All' : lost || 'None'} of them lost`)
// Go and Hold carry the trades taken, Skip the ones taken against it.
const rowOf = (v) => ({ label: v.label, obeyed: v.obeyed || 0, n: 0, ...(v.label === 'SKIP' ? v.overridden : v.taken) })

export default function VerdictScorecard({ accountId, apiParams }) {
  const { data, isLoading, error, allAccounts, refresh } = useVerdictScorecard(accountId, apiParams)
  const { tradesWithVerdict = 0, tradesTotal = 0 } = data?.coverage || {}
  const against = data?.skipOverrideHeadline
  const rows = (Array.isArray(data?.byVerdict) ? data.byVerdict : []).map(rowOf)
  const left = rows.find((r) => r.label === 'SKIP')?.obeyed
  return (
    <Part title="How Compass's verdicts turned out" help="Before you enter a trade you can ask Compass about it, in the trade form. It answers Go, Hold or Skip.">
      {allAccounts
        ? <Nothing>Verdicts are kept for each account. Choose one account to see them.</Nothing>
        : error && !data
          ? <LoadFailed what="the verdicts" error={error} onRetry={refresh} />
          : !data
            ? (isLoading ? <Waiting kind="table" n={3} /> : <Nothing>No verdicts yet.</Nothing>)
            : !tradesWithVerdict
              ? <Nothing>None of your trades has a verdict yet. Ask Compass in the trade form before you enter, and this shows how its Go, Hold and Skip turned out.</Nothing>
              : (
                <>
                  {against?.n > 0 && (
                    <p className={p.text} role="note">
                      You took {plural(against.n, 'trade')} that Compass said to skip. {lostWords(against.n, against.losses || 0)}, for a result
                      of <strong data-private className={p.value} data-tone={toneOf(against.netPnl)}>{fmtSignedDollar(against.netPnl || 0)}</strong>.
                    </p>
                  )}
                  <StatTable
                    label="Results by verdict" rows={rows} keyOf={(r) => r.label} countOf={(r) => r.n || 0} noteOf={(r) => NOTES[r.label]}
                    columns={[
                      { key: 'name', label: 'Verdict', cell: (r) => VERDICTS[r.label] || r.label },
                      { key: 'pnl', label: 'P&L', main: true, money: true, bar: (r) => r.netPnl, sign: (r) => r.netPnl, cell: (r) => (r.netPnl == null || !r.n ? '—' : fmtSignedDollar(r.netPnl)) }, // privacy: a money column (StatTable)
                      { key: 'n', label: 'Trades', cell: (r) => r.n || 0 },
                      { key: 'rate', label: 'Win rate', cell: (r) => rateText(r.winRate, r.n) },
                      { key: 'r', label: 'Average R', cell: (r) => rText(r.avgR) },
                    ]}
                  />
                  <p className={p.foot}>
                    {left > 0 && `You left ${plural(left, 'trade')} alone that Compass said to skip. `}
                    From the {tradesWithVerdict} of {plural(tradesTotal, 'closed trade')} you checked with Compass first.
                  </p>
                </>
              )}
    </Part>
  )
}
