// The boards a member can start from. Each tiles the whole 24 x 20 board. `starter`: the ones a
// member with nothing stored opens on.
//
// The first three keep the ids and the arrangements of the scan board they replace
// (focus/board/boardModel.js PRESETS), so a member who was on one of those opens on the same page.
// Every widget is on a colour link, as on Charts: a Results widget drives what shares its colour.
// ⛔ No ready-made board has a table or a heat map (owner, 2026-11-17); a member can add either.
import { CONTRACT, CONTRACTS, DAYS, GROUPS, INTEREST, IV_RANK, NUMBERS, PLOT, RESULTS, SCREENS, SPREAD, VOLUME, WHY } from './widgetTypes'

const W = (type, x, y, w, h, color = 'A', opts = null) => ({ type, x, y, w, h, color, ...(opts ? { opts } : {}) })

export const PRESETS = Object.freeze([
  { id: 'board', name: 'Board', starter: true, blurb: 'A big chart, your results, and why each stock is there.',
    widgets: [W('chart', 0, 0, 17, 20), W(RESULTS, 17, 0, 7, 13, 'A', { rows: 'line' }), W(WHY, 17, 13, 7, 7)] },
  { id: 'compare', name: 'Two screens', starter: true, blurb: 'Two screens side by side, each with a chart of its own.',
    widgets: [W(RESULTS, 0, 0, 5, 20, 'A', { rows: 'line' }), W('chart', 5, 0, 14, 10), W('chart', 5, 10, 14, 10, 'B'), W(RESULTS, 19, 0, 5, 20, 'B', { rows: 'line', nth: 1 })] },
  { id: 'three', name: 'Three columns', blurb: 'Screens always visible, then results, then the chart with news under it.',
    widgets: [W(SCREENS, 0, 0, 4, 20), W(RESULTS, 4, 0, 7, 20, 'A', { rows: 'line' }), W('chart', 11, 0, 13, 15), W('news', 11, 15, 13, 5)] },
  { id: 'list', name: 'List first', blurb: 'A wide list to read down; the chart and the reasons beside it.',
    widgets: [W(RESULTS, 0, 0, 9, 20, 'A', { rows: 'two' }), W('chart', 9, 0, 15, 13), W(WHY, 9, 13, 15, 7)] },
  { id: 'groups', name: 'Groups first', blurb: 'The themes a list is made of. Press one to see its stocks, then a stock to see its chart.',
    widgets: [W(GROUPS, 0, 0, 6, 20, 'A', { by: 'theme' }), W(RESULTS, 6, 0, 6, 20, 'A', { rows: 'line' }), W('chart', 12, 0, 12, 13), W(WHY, 12, 13, 12, 7)] },
  { id: 'inside', name: 'Inside a list', blurb: 'A list in figures: its averages, its sectors, how strong its stocks are and how far they move in a day.',
    widgets: [W(RESULTS, 0, 0, 6, 20, 'A', { rows: 'line' }), W(NUMBERS, 6, 0, 18, 3), W(GROUPS, 6, 3, 8, 8), W(PLOT, 14, 3, 10, 8), W(SPREAD, 6, 11, 8, 9, 'A', { field: 'adr_pct' }), W('chart', 14, 11, 10, 9)] },
  { id: 'days', name: 'Day by day', blurb: 'How many stocks a screen found on each past day. Press a day to see its list.',
    widgets: [W(RESULTS, 0, 0, 6, 20, 'A', { rows: 'line' }), W(DAYS, 6, 0, 18, 8), W('chart', 6, 8, 18, 12)] },
])

// The Options side's (sides.js). Pressing a row in any of the lists puts its stock on the chart and its contract on the card.
export const OPTION_PRESETS = Object.freeze([
  { id: 'opt-contracts', name: 'Contracts', starter: true, blurb: 'Every listed option by the numbers you choose; the chart, and the one you press up close.',
    widgets: [W(CONTRACTS, 0, 0, 11, 20), W('chart', 11, 0, 13, 12), W(CONTRACT, 11, 12, 13, 8)] },
  { id: 'opt-volume', name: 'Unusual volume', starter: true, blurb: 'The stocks whose options traded far more than usual, what was opened there, and the news.',
    widgets: [W(VOLUME, 0, 0, 8, 20), W('chart', 8, 0, 16, 12), W(INTEREST, 8, 12, 9, 8, 'A', { of: 'stock' }), W('news', 17, 12, 7, 8)] },
  { id: 'opt-volatility', name: 'Volatility', starter: true, blurb: 'Where options are dear or cheap for the stock itself, and the contracts to look at there.',
    widgets: [W(IV_RANK, 0, 0, 7, 20), W('chart', 7, 0, 17, 11), W(CONTRACTS, 7, 11, 10, 9, 'A', { of: 'stock' }), W(CONTRACT, 17, 11, 7, 9)] },
])

// "Board" gave its list more height on 2026-12-24, and "Inside a list" its pictures some of the figures' on 2026-12-26. A board nobody has rearranged since it was made is on the new arrangement too;
// one that was changed in any way is the member's own and stays as it is.
const WAS = {
  board: { '17,0,7,12': { h: 13 }, '17,12,7,8': { y: 13, h: 7 } },
  inside: { '6,0,18,4': { h: 3 }, '6,4,8,8': { y: 3 }, '14,4,10,8': { y: 3 }, '6,12,8,8': { y: 11, h: 9 }, '14,12,10,8': { y: 11, h: 9 } },
}
export function redrawn(board) {
  const to = board.changed ? null : WAS[board.preset]
  if (!to) return board
  const at = board.widgets.map(w => to[`${w.x},${w.y},${w.w},${w.h}`] || null)
  return at.filter(Boolean).length === Object.keys(to).length ? { ...board, widgets: board.widgets.map((w, i) => (at[i] ? { ...w, ...at[i] } : w)) } : board
}

// A tablet's: fewer, bigger widgets. `side` reads best held sideways, `stack` upright.
export const TABLET_PRESETS = Object.freeze([
  { id: 'side', name: 'Side by side', starter: true, blurb: 'Results on the left; the chart and the reasons on the right.',
    widgets: [W(RESULTS, 0, 0, 9, 20, 'A', { rows: 'line' }), W('chart', 9, 0, 15, 13), W(WHY, 9, 13, 15, 7)] },
  { id: 'stack', name: 'Stacked', starter: true, blurb: 'The chart on top, the results under it, both the full width.',
    widgets: [W('chart', 0, 0, 24, 10), W(RESULTS, 0, 10, 24, 10, 'A', { rows: 'line' })] },
  { id: 'top', name: 'Chart on top', blurb: 'The chart across the top; results and the reasons side by side under it.',
    widgets: [W('chart', 0, 0, 24, 9), W(RESULTS, 0, 9, 13, 11, 'A', { rows: 'two' }), W(WHY, 13, 9, 11, 11)] },
  { id: 'side-inside', name: 'Inside a list', blurb: 'A list in figures: its averages, its sectors, and how far its stocks move in a day.',
    widgets: [W(RESULTS, 0, 0, 9, 20, 'A', { rows: 'line' }), W(NUMBERS, 9, 0, 15, 5), W(GROUPS, 9, 5, 15, 8), W(SPREAD, 9, 13, 15, 7, 'A', { field: 'adr_pct' })] },
  { id: 'top-days', name: 'Day by day', blurb: 'How many stocks a screen found on each past day; the list and the chart under it.',
    widgets: [W(DAYS, 0, 0, 24, 7), W(RESULTS, 0, 7, 10, 13, 'A', { rows: 'line' }), W('chart', 10, 7, 14, 13)] },
])

// A phone's: one widget on show at a time, so what counts is their order in the strip. Results first, always.
const strip = types => types.map(([type, opts = null], i) => W(type, 0, i, 24, 1, 'A', opts))
export const PHONE_PRESETS = Object.freeze([
  { id: 'phone', name: 'My board', starter: true, blurb: 'Your results, what they are made of, and how many there were each day.',
    widgets: strip([[RESULTS, { rows: 'two' }], [GROUPS], [DAYS]]) },
  { id: 'phone-two', name: 'Two screens', blurb: 'Two screens of your own, and every other one a tap away.',
    widgets: strip([[RESULTS, { rows: 'two' }], [RESULTS, { rows: 'two', nth: 1 }], [SCREENS]]) },
  { id: 'phone-numbers', name: 'Read a list', blurb: 'A list in figures: its averages, its sectors, and how far its stocks move in a day.',
    widgets: strip([[RESULTS, { rows: 'two' }], [NUMBERS], [GROUPS], [SPREAD, { field: 'adr_pct' }]]) },
])
export const presetsFor = tier => (tier === 'phone' ? PHONE_PRESETS : tier === 'tablet' ? TABLET_PRESETS : PRESETS)
