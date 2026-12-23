// The boards a member can start from. Each tiles the whole 24 x 20 board. `starter`: the ones a
// member with nothing stored opens on.
//
// The first three keep the ids and the arrangements of the scan board they replace
// (focus/board/boardModel.js PRESETS), so a member who was on one of those opens on the same page.
// Every widget is on a colour link, as on Charts: a Results widget drives what shares its colour.
import { RESULTS, WHY, SCREENS } from './widgetTypes'

const W = (type, x, y, w, h, color = 'A', opts = null) => ({ type, x, y, w, h, color, ...(opts ? { opts } : {}) })

export const PRESETS = Object.freeze([
  { id: 'board', name: 'Board', starter: true, blurb: 'A big chart, your results, and why each stock is there.',
    widgets: [W('chart', 0, 0, 17, 20), W(RESULTS, 17, 0, 7, 12, 'A', { rows: 'line' }), W(WHY, 17, 12, 7, 8)] },
  { id: 'compare', name: 'Two screens', starter: true, blurb: 'Two screens side by side, each with a chart of its own.',
    widgets: [W(RESULTS, 0, 0, 5, 20, 'A', { rows: 'line' }), W('chart', 5, 0, 14, 10), W('chart', 5, 10, 14, 10, 'B'), W(RESULTS, 19, 0, 5, 20, 'B', { rows: 'line', nth: 1 })] },
  { id: 'three', name: 'Three columns', blurb: 'Screens always visible, then results, then the chart with news under it.',
    widgets: [W(SCREENS, 0, 0, 4, 20), W(RESULTS, 4, 0, 7, 20, 'A', { rows: 'line' }), W('chart', 11, 0, 13, 15), W('news', 11, 15, 13, 5)] },
  { id: 'list', name: 'List first', blurb: 'A wide list to read down; the chart and the reasons beside it.',
    widgets: [W(RESULTS, 0, 0, 9, 20, 'A', { rows: 'two' }), W('chart', 9, 0, 15, 13), W(WHY, 9, 13, 15, 7)] },
])

// A tablet's: fewer, bigger widgets. `side` reads best held sideways, `stack` upright.
export const TABLET_PRESETS = Object.freeze([
  { id: 'side', name: 'Side by side', starter: true, blurb: 'Results on the left; the chart and the reasons on the right.',
    widgets: [W(RESULTS, 0, 0, 9, 20, 'A', { rows: 'line' }), W('chart', 9, 0, 15, 13), W(WHY, 9, 13, 15, 7)] },
  { id: 'stack', name: 'Stacked', starter: true, blurb: 'The chart on top, the results under it, both the full width.',
    widgets: [W('chart', 0, 0, 24, 10), W(RESULTS, 0, 10, 24, 10, 'A', { rows: 'line' })] },
  { id: 'top', name: 'Chart on top', blurb: 'The chart across the top; results and the reasons side by side under it.',
    widgets: [W('chart', 0, 0, 24, 9), W(RESULTS, 0, 9, 13, 11, 'A', { rows: 'two' }), W(WHY, 13, 9, 11, 11)] },
])
export const presetsFor = tier => (tier === 'tablet' ? TABLET_PRESETS : PRESETS)
