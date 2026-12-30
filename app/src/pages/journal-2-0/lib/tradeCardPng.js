// The picture of one closed trade (cardPicture.js draws it).
import { dateWord, money, moneySigned, percent, rMultiple } from '../../../lib/journal-2-0'
import { DASH, pictureBlob, toneOf } from './cardPicture'

const held = (n) => (n == null || !Number.isFinite(n) ? DASH : n <= 0 ? 'Same day' : `${n} day${n === 1 ? '' : 's'}`)

/** `trade`: what the trade's page holds. After fees when that is known, as everywhere. */
export function renderTradeCardPng(trade) {
  const t = trade || {}
  const net = t.pnlDollarNet ?? t.pnlDollar ?? null
  const pct = t.pnlPercent ?? null
  return pictureBlob({
    aside: `Closed ${dateWord(t.exitDate, null)}`,
    title: t.symbol,
    note: [t.side, t.side && t.result ? String(t.result).toLowerCase() : t.result].filter(Boolean).join(', '),
    figure: { label: 'Net P&L', text: moneySigned(net), ink: toneOf(net) },
    beside: { text: pct == null ? null : percent(pct, { dp: 2, signed: true }), ink: toneOf(pct) },
    cells: [
      { label: 'R multiple', text: rMultiple(t.rMultiple ?? null), room: 0.8 },
      { label: 'Entry to exit', text: `${money(t.entryPrice)} → ${money(t.exitPrice)}`, room: 1.4 },
      { label: 'Setup', text: t.setup || DASH, room: 1.3 },
      { label: 'Hold time', text: held(t.holdDays), room: 0.7 },
    ],
  })
}
