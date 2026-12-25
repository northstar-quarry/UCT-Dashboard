/**
 * Trade Journal stats grid — 6×2 = 12 stat cards.
 * Spec §11.1, §14.6.
 *
 * Pure presentational. Consumes a summary object from `summaryStats()`
 * in calculations.js. BE trades excluded from Win rate, Avg win, Avg
 * Loss per §14.6 — the summary object already honors this.
 */

import {
  money,
  moneySigned,
  percent,
  profitFactor as formatPF,
  holdDaysDisplay,
} from '../../../lib/journal-2-0'
import styles from './StatsGrid.module.css'

function Card({ label, value, sublabel, valueClass, isPrivate }) {
  return (
    <div className={styles.card}>
      <div className={styles.label}>{label}</div>
      <div className={`${styles.value} ${valueClass || ''}`} data-private={isPrivate || undefined}>{value}</div>
      {sublabel && <div className={styles.sublabel}>{sublabel}</div>}
    </div>
  )
}

export default function StatsGrid({ summary }) {
  if (!summary) {
    return <div className={styles.empty}>No data</div>
  }

  const hasTrades = summary.totalTrades > 0
  const dash = '—'

  return (
    <div className={styles.grid} role="group" aria-label="Trade summary stats">
      <Card
        label="Total trades"
        value={summary.totalTrades}
        sublabel={
          hasTrades
            ? `${summary.wins}W / ${summary.losses}L / ${summary.bes}BE`
            : null
        }
      />
      <Card
        label="Win rate"
        value={summary.winRate == null ? dash : percent(summary.winRate, { dp: 1, isRatio: false })}
      />
      <Card
        label="Avg win"
        value={summary.avgWinPercent == null ? dash : percent(summary.avgWinPercent, { dp: 2, signed: true })}
        valueClass={summary.avgWinPercent != null ? styles.pos : ''}
      />
      <Card
        label="Avg loss"
        value={summary.avgLossPercent == null ? dash : percent(summary.avgLossPercent, { dp: 2, signed: true })}
        valueClass={summary.avgLossPercent != null ? styles.neg : ''}
      />
      <Card isPrivate
        label="Avg P&L / trade"
        value={summary.avgPnlPerTrade == null ? dash : moneySigned(summary.avgPnlPerTrade)}
        valueClass={
          summary.avgPnlPerTrade > 0
            ? styles.pos
            : summary.avgPnlPerTrade < 0
              ? styles.neg
              : ''
        }
      />
      <Card
        label="Profit factor"
        value={hasTrades ? formatPF(summary.profitFactor) : dash}
      />
      <Card isPrivate
        label="Total P&L"
        value={hasTrades ? moneySigned(summary.totalPnl) : dash}
        valueClass={
          summary.totalPnl > 0 ? styles.pos : summary.totalPnl < 0 ? styles.neg : ''
        }
      />
      <Card isPrivate
        label="Largest win"
        value={hasTrades && summary.largestWin > 0 ? money(summary.largestWin) : dash}
        valueClass={summary.largestWin > 0 ? styles.pos : ''}
      />
      <Card isPrivate
        label="Largest loss"
        value={hasTrades && summary.largestLoss < 0 ? money(summary.largestLoss) : dash}
        valueClass={summary.largestLoss < 0 ? styles.neg : ''}
      />
      <Card
        label="Avg hold"
        value={summary.avgHold == null ? dash : holdDaysDisplay(summary.avgHold)}
      />
      <Card label="Max consec. wins" value={summary.maxConsecWins} />
      <Card label="Max consec. losses" value={summary.maxConsecLosses} />
    </div>
  )
}
