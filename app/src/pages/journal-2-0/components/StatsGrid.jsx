/**
 * What a list of closed trades comes to (spec §11.1, §14.6), from the object of `summaryStats()`: the result first, then
 * the averages, the single trades and the runs. Break-even trades are in the count and in the averages a trade, not in
 * the win rate, the average win or the average loss.
 *
 * Trades that another member shares come without their dollars (every one is 0): the figures in dollars are left out then.
 */
import { holdDaysDisplay, moneySigned, percent, profitFactor as formatPF } from '../../../lib/journal-2-0'
import { WORDING } from '../lib/sampleSize'
import { plural, rateText, sentence, tooFew } from './analytics/partWords'
import { Figure, Nothing } from './analytics/parts'
import styles from './StatsGrid.module.css'

const pct = (v) => (v == null ? '—' : percent(v, { dp: 2, signed: true }))
const dollars = (v) => (v ? moneySigned(v) : '—')   // privacy: a formatter, its figures are `money` below

export default function StatsGrid({ summary }) {
  if (!summary) return <Nothing>No data</Nothing>
  const { totalTrades: n, wins, losses, bes, largestWin, largestLoss } = summary
  const decided = wins + losses
  const few = decided > 0 && tooFew(decided)
  const inDollars = !decided || largestWin !== 0 || largestLoss !== 0
  return (
    <dl className={styles.stats} role="group" aria-label="Trade summary stats" data-dollars={inDollars || undefined}>
      {inDollars && <Figure label="Total P&L" value={n ? moneySigned(summary.totalPnl) : '—'} sign={summary.totalPnl} money />}
      <Figure label="Win rate" value={rateText(decided ? wins / decided : null, decided, wins)} few={few} note={few ? sentence(WORDING.too_few) : null} />
      <Figure label="Trades" value={n.toLocaleString('en-US')} note={n ? `${plural(wins, 'win')}, ${plural(losses, 'loss', 'losses')}${bes ? `, ${bes} even` : ''}` : null} />
      {inDollars && <Figure label="Average P&L" value={summary.avgPnlPerTrade == null ? '—' : moneySigned(summary.avgPnlPerTrade)} sign={summary.avgPnlPerTrade} money />}
      {inDollars && <Figure label="Profit factor" value={n ? formatPF(summary.profitFactor) : '—'} />}
      <Figure label="Average hold" value={summary.avgHold == null ? '—' : holdDaysDisplay(summary.avgHold)} />
      <Figure label="Average win" value={pct(summary.avgWinPercent)} sign={summary.avgWinPercent} />
      <Figure label="Average loss" value={pct(summary.avgLossPercent)} sign={summary.avgLossPercent} />
      {inDollars && <Figure label="Largest win" value={dollars(Math.max(0, largestWin))} sign={Math.max(0, largestWin)} money />}
      {inDollars && <Figure label="Largest loss" value={dollars(Math.min(0, largestLoss))} sign={Math.min(0, largestLoss)} money />}
      <Figure label="Longest winning streak" value={n ? plural(summary.maxConsecWins, 'win') : '—'} />
      <Figure label="Longest losing streak" value={n ? plural(summary.maxConsecLosses, 'loss', 'losses') : '—'} />
    </dl>
  )
}
