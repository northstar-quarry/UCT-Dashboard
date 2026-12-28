// The picture of one trading day (cardPicture.js draws it).
import { moneySigned, rMultiple } from '../../../lib/journal-2-0'
import { DASH, pictureBlob, toneOf } from './cardPicture'

/** The trade that made the most. */
const bestTrade = (trades) => (trades || []).filter((t) => t?.symbol && Number.isFinite(t.pnlDollar))
  .reduce((best, t) => (best && best.pnlDollar >= t.pnlDollar ? best : t), null)

/** `dateLabel`: the day in words. `metrics`: the day's figures as its page has them. `trades`: for the best one. */
export function renderDayCardPng(dateLabel, metrics, trades) {
  const m = metrics || {}
  const net = m.netPnlDollar ?? null
  const best = bestTrade(trades)
  return pictureBlob({
    aside: 'Day',
    title: dateLabel,
    figure: { label: 'Net P&L', text: moneySigned(net), ink: toneOf(net) },
    beside: { text: Number.isFinite(m.winRate) ? `${(m.winRate * 100).toFixed(0)}% win rate` : null },
    cells: [
      { label: 'Trades', text: m.tradeCount != null ? String(m.tradeCount) : DASH, room: 0.8 },
      { label: 'Winners and losers', text: m.winners != null && m.losers != null ? `${m.winners} and ${m.losers}` : DASH },
      { label: 'R', text: rMultiple(m.rSum ?? null), room: 0.8 },
      { label: 'Best trade', text: best ? `${best.underlying ?? best.symbol} ${moneySigned(best.pnlDollar ?? null)}` : DASH, ink: toneOf(best?.pnlDollar), room: 1.4 },
    ],
  })
}
