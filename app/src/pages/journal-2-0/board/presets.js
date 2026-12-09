// The boards a member can start from. Every widget type here is in catalogue.json (presets.test.js
// holds that), and every preset is laid by hand on the 12 columns with no gaps and no overlaps.
// `starter: true` presets are the boards a member with nothing stored opens on.
const W = (type, x, y, w, h, more) => ({ type, x, y, w, h, ...(more || {}) })

export const PRESETS = Object.freeze([
  { id: 'overview', name: 'Overview', starter: true, blurb: 'How you are doing: results, the equity curve and where the money comes from.',
    widgets: [
      W('net-pnl', 0, 0, 3, 3), W('win-rate', 3, 0, 3, 3), W('profit-factor', 6, 0, 3, 3), W('expectancy', 9, 0, 3, 3),
      W('equity-curve', 0, 3, 12, 6),
      W('daily-pnl', 0, 9, 6, 6), W('setup-net', 6, 9, 6, 6),
      W('recent-trades', 0, 15, 6, 7), W('symbol-table', 6, 15, 6, 7),
    ] },
  { id: 'edge', name: 'Edge', starter: true, blurb: 'Where your edge is: by setup, symbol, side, time of day and hold time.',
    widgets: [
      W('setup-expectancy', 0, 0, 6, 6), W('setup-table', 6, 0, 6, 6),
      W('hour-net', 0, 6, 6, 6), W('weekday-net', 6, 6, 6, 6),
      W('hold-expectancy', 0, 12, 6, 6), W('long-short', 6, 12, 6, 4), W('r-distribution', 6, 16, 6, 6),
      W('symbol-net', 0, 18, 6, 6),
    ] },
  { id: 'risk', name: 'Risk', starter: true, blurb: 'What you have on, what it could cost and how deep the drawdowns ran.',
    widgets: [
      W('open-risk', 0, 0, 4, 4), W('open-pnl', 4, 0, 4, 4), W('max-drawdown', 8, 0, 4, 4),
      W('open-positions', 0, 4, 6, 8), W('streaks', 6, 4, 6, 4), W('avg-win-loss', 6, 8, 6, 4),
      W('drawdown-months', 0, 12, 6, 6), W('stop-use', 6, 12, 6, 4), W('best-worst', 6, 16, 4, 3),
    ] },
  { id: 'psychology', name: 'Psychology', blurb: 'What mistakes and feelings cost, and whether planned trades do better.',
    widgets: [
      W('mistake-cost', 0, 0, 6, 6), W('emotion-net', 6, 0, 6, 6),
      W('plan-linked', 0, 6, 6, 4), W('result-split', 6, 6, 6, 4),
      W('day-result', 0, 10, 12, 6),
    ] },
  { id: 'today', name: 'Today', blurb: 'Your open book, plan and risk for the session.',
    widgets: [
      W('coach-strip', 0, 0, 12, 3),
      W('open-risk', 0, 3, 4, 3), W('open-pnl', 4, 3, 4, 3), W('days-open', 8, 3, 4, 3),
      W('open-book', 0, 6, 12, 10),
      W('today-note', 0, 16, 6, 6), W('checklist-today', 6, 16, 6, 6),
      W('week-strip', 0, 22, 12, 4),
      W('goals', 0, 26, 6, 6), W('regime', 6, 26, 6, 4),
    ] },
  { id: 'trades', name: 'Trades', blurb: 'The full trade log with the headline numbers above it.',
    widgets: [
      W('net-pnl', 0, 0, 3, 3), W('win-rate', 3, 0, 3, 3), W('profit-factor', 6, 0, 3, 3), W('expectancy', 9, 0, 3, 3),
      W('trade-log', 0, 3, 12, 12),
      W('setup-net', 0, 15, 6, 6), W('symbol-table', 6, 15, 6, 6),
    ] },
  { id: 'book', name: 'Open book', blurb: 'What you hold right now, what it risks, and the account.',
    widgets: [
      W('open-risk', 0, 0, 4, 3), W('open-pnl', 4, 0, 4, 3), W('days-open', 8, 0, 4, 3),
      W('open-book', 0, 3, 12, 10),
    ] },
  { id: 'calendar', name: 'Calendar', blurb: 'The month day by day, with how each weekday goes.',
    widgets: [
      W('month-calendar', 0, 0, 12, 13),
      W('weekday-net', 0, 13, 6, 6), W('day-result', 6, 13, 6, 6),
    ] },
  { id: 'review', name: 'Review', blurb: 'This period against the last, month by month, with your best and worst trades.',
    widgets: [
      W('period-compare', 0, 0, 6, 4), W('goal', 6, 0, 3, 4), W('profitable-days', 9, 0, 3, 4),
      W('monthly-pnl', 0, 4, 6, 6), W('monthly-table', 6, 4, 6, 6),
      W('best-trades', 0, 10, 6, 8), W('worst-trades', 6, 10, 6, 8),
    ] },
])
export const presetById = id => PRESETS.find(p => p.id === id) || null
