// The picture of one month (cardPicture.js draws it).
import { dateWord, moneySigned } from '../../../lib/journal-2-0'
import { DASH, pictureBlob, toneOf } from './cardPicture'

/** `monthLabel`: "August 2026". `days`: the calendar's days. `totals`: the month's figures as the calendar has them. */
export function renderMonthCardPng(monthLabel, days, totals) {
  const t = totals || {}
  const traded = (days || []).filter((d) => (d.tradeCount || 0) > 0)
  const gained = traded.filter((d) => (d.pnlDollar || 0) > 0).length
  const best = traded.reduce((top, d) => (top && (top.pnlDollar || 0) >= (d.pnlDollar || 0) ? top : d), null)
  const net = t.netPnlDollar ?? t.pnlDollar ?? null
  const decided = (t.winners || 0) + (t.losers || 0)
  return pictureBlob({
    aside: 'Month',
    title: monthLabel,
    figure: { label: 'Net P&L', text: moneySigned(net), ink: toneOf(net) },
    beside: { text: decided > 0 ? `${((t.winners / decided) * 100).toFixed(0)}% win rate` : null },
    days: traded.map((d) => d.pnlDollar || 0),
    daysNote: `${gained} of ${traded.length} days with a gain`,
    cells: [
      { label: 'Trades', text: t.tradeCount != null ? String(t.tradeCount) : DASH, room: 0.8 },
      { label: 'Winners and losers', text: t.winners != null && t.losers != null ? `${t.winners} and ${t.losers}` : DASH },
      { label: 'Best day', text: best ? `${moneySigned(best.pnlDollar ?? null)}, ${dateWord(best.date, Number(best.date.slice(0, 4)))}` : DASH, ink: toneOf(best?.pnlDollar), room: 1.4 },
    ],
  })
}
