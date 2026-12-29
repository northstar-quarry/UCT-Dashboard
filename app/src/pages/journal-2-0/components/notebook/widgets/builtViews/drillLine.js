// One row behind a figure on a Journal board, in the columns every kind of row shares (DrillLines.jsx draws them). Pure:
// `{ name, tag, part, why, net, last, href, sym }` is what the row is, a word beside it, when or how long, what sets it
// apart, what it made, one more figure, the page it opens, and the symbol whose chart it can show.
import { money, rMultiple } from '../../../../../../lib/journal-2-0/format'
import { hideIfPrivate } from '../../../../../../lib/privacyMode'
import { noteHref } from '../../../../lib/noteHref'
import { countNoun, dayLabel, strategyWords, tradeHref } from './builtModel'

/** Wave 10 (Task 10.17): a drilled options strategy opens in the existing options drawer (ruling R-30: the Journal's
 *  trades tab opens the strategy its `openTrade` parameter names, `TradeJournalTab`), the door a note's linked
 *  strategy already uses (`NoteEditorPage`). */
export const optionHref = (id) => `/journal?j2tab=journal&openTrade=${encodeURIComponent(String(id))}`
const dayHref = (day) => `/journal-2-0/calendar/${encodeURIComponent(day)}`
const positionHref = (sym) => `/journal-2-0/position/${encodeURIComponent(sym)}`
export const chartHref = (sym) => `/charts?sym=${encodeURIComponent(sym)}`

const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const text = (v) => (typeof v === 'string' && v ? v : '')
const number = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const many = (n, unit) => `${n} ${countNoun(unit, n)}`
const rText = (v) => (number(v) === null ? '' : rMultiple(v))

export function drillLine(sourceKey, r, asOf) {
  const day = dayLabel(r.day, asOf)
  const toDay = DAY.test(r.day || '') ? dayHref(r.day) : null
  switch (sourceKey) {
    case 'trading_days':
      return { name: day, part: many(Number(r.trades) || 0, 'trades'), net: number(r.net), href: toDay }
    case 'open_positions': {
      const sym = TICKER.test(r.symbol || '') ? r.symbol : null
      const risk = number(r.riskDollars)
      return {
        name: text(r.symbol) || 'A position', tag: text(r.side), part: number(r.daysOpen) === null ? '' : many(r.daysOpen, 'days'), why: text(r.setup),
        net: number(r.unrealised), last: r.hasStop === false ? 'No stop' : risk === null ? '' : `${hideIfPrivate(money(risk))} at risk`,
        href: sym && positionHref(sym), sym,
      }
    }
    case 'options_strategies':      // an open one has no result yet, and no page of its own
      return {
        name: text(r.label) || 'A strategy', tag: strategyWords(text(r.label2)), part: day, why: r.open === true ? 'Open' : '',
        net: number(r.net), last: rText(r.r), href: text(r.strategyId) && r.open !== true ? optionHref(r.strategyId) : null,
      }
    case 'notes':
      return { name: text(r.label) || 'Untitled note', last: day, href: text(r.noteId) ? noteHref(r.noteId) : null, wide: true }
    case 'routine_history':
      return { name: day, part: text(r.stateLabel), why: text(r.label2) || text(r.label), href: toDay }
    case 'tracker_history':
      return { name: day, part: text(r.text), why: text(r.label), href: toDay }
    default:
      return {
        name: text(r.symbol) || 'A trade', tag: text(r.side), part: day, why: r.flagged === true ? 'Flagged' : text(r.setup), flagged: r.flagged === true,
        net: number(r.net), none: 'no data', last: rText(r.r), href: text(r.id) ? tradeHref(r.id) : null, sym: TICKER.test(r.symbol || '') ? r.symbol : null,
      }
  }
}

/** The rows as lines. What sets a row apart is said only where the rows differ in it (behind "Breakout" every trade would
 *  repeat it), and a flagged trade always says so. */
export function drillLines(sourceKey, rows, asOf) {
  const lines = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === 'object').map((r) => drillLine(sourceKey, r, asOf))
  const differ = new Set(lines.map((l) => l.why || '')).size > 1
  return lines.map((l) => (l.why && !differ && !l.flagged ? { ...l, why: '' } : l))
}

/** The one symbol every line is about, or null. */
export const onlySymbol = (lines) => (lines.length > 0 && lines[0].sym && lines.every((l) => l.sym === lines[0].sym) ? lines[0].sym : null)
