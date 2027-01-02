// The boards a member can start from. Every widget type here is in the registry (presets.test.js holds that), and every
// preset is laid by hand on the 12 columns with no gaps and no overlaps.
//   starter   a member with nothing stored opens on these, in this order
//   section   stands for one of the Journal's pages (sections.js); given once to boards older than it
//   session   the part of the trading day it is for
// A preset is one screen (SCREEN_ROWS at most), as a Charts layout is: on a desktop it fills the window with nothing
// below the fold. Two widgets that take turns share a slot as tabs (`tabOf`: the host's place in the list), with short
// names (`title`): the whole ones do not fit side by side on a third of the board.
export const SCREEN_ROWS = 16
const W = (type, x, y, w, h, more) => ({ type, x, y, w, h, ...(more || {}) })
// The figures along the top: [type, a shorter name] where the whole one would break onto a second line on a phone or a tablet.
const tiles = (...types) => types.map(t => [t].flat()).map(([t, title], i) => W(t, i * (12 / types.length), 0, 12 / types.length, 3, title && { title }))

export const PRESETS = Object.freeze([
  { id: 'today', name: 'Today', starter: true, section: true, session: 'market', blurb: 'What you hold and what it risks, your week and your curve, with your note, your checklist and your last trades beside them.',
    widgets: [
      W('open-book', 0, 0, 8, 8), W('week-strip', 0, 8, 8, 3), W('equity-curve', 0, 11, 8, 5),
      W('today-note', 8, 0, 4, 6), W('checklist-today', 8, 0, 4, 6, { tabOf: 3, title: 'Checklist' }), W('recent-trades', 8, 6, 4, 10),
    ] },
  { id: 'trades', name: 'Trades', starter: true, section: true, blurb: 'Your open book and every closed trade over your own chart. Click one and the chart shows it.',
    widgets: [
      W('open-book', 0, 0, 12, 8), W('trade-log', 0, 0, 12, 8, { tabOf: 0 }),
      W('chart', 0, 8, 12, 8),
    ] },
  { id: 'calendar', name: 'Calendar', starter: true, section: true, blurb: 'The month day by day, with how each weekday goes.',
    widgets: [
      W('month-calendar', 0, 0, 8, 16),
      W('daily-pnl', 8, 0, 4, 8), W('weekday-net', 8, 8, 4, 8, { title: 'By weekday' }), W('day-result', 8, 8, 4, 8, { tabOf: 2, title: 'Average day' }),
    ] },
  { id: 'notebook', name: 'Notebook', starter: true, section: true, blurb: 'Your whole Notebook, edge to edge. Add a widget and it makes room.',
    widgets: [W('notebook-page', 0, 0, 12, SCREEN_ROWS)] },
  // (`overview` is its stored id: it was called Overview until 2026-12-28, beside Edge and Risk, which are now for the asking)
  { id: 'overview', name: 'Performance', starter: true, blurb: 'How you are doing and where it comes from: your results, your curve, and what your setups, days and symbols make.',
    widgets: [
      W('results', 0, 0, 12, 3),
      W('equity-curve', 0, 3, 8, 7), W('setup-net', 8, 3, 4, 7),
      W('daily-pnl', 0, 10, 4, 6), W('monthly-pnl', 0, 10, 4, 6, { tabOf: 3 }),
      // ("Hour opened", as Insights has the hours closed: until 2026-12-31 it was "Hour", and 10 AM could be green here and red there.
      // "Held": with "Hold time" the three names were wider than their row on a tablet)
      W('weekday-net', 4, 10, 4, 6, { title: 'Day' }), W('hour-net', 4, 10, 4, 6, { tabOf: 5, title: 'Hour opened' }), W('hold-net', 4, 10, 4, 6, { tabOf: 5, title: 'Held' }),
      W('symbol-table', 8, 10, 4, 6, { title: 'Symbol' }), W('long-short', 8, 10, 4, 6, { tabOf: 8, title: 'Side' }), W('r-distribution', 8, 10, 4, 6, { tabOf: 8, title: 'R multiple' }),
    ] },
  { id: 'compass', name: 'Compass', starter: true, section: true, blurb: 'Talk to your coach, with the reviews and recaps it wrote beside you.',
    widgets: [
      W('coach-chat', 0, 0, 7, 16),
      W('week-review', 7, 0, 5, 16, { title: 'Your week' }), W('day-recap', 7, 0, 5, 16, { tabOf: 1 }), W('trader-profile', 7, 0, 5, 16, { tabOf: 1, title: 'About you' }),
    ] },
  { id: 'edge', name: 'Edge', blurb: 'Where your edge is: by setup, symbol, side, time of day and hold time.',
    widgets: [
      W('setup-table', 0, 0, 8, 6), W('setup-expectancy', 8, 0, 4, 6),
      W('weekday-net', 0, 6, 4, 5), W('hold-expectancy', 4, 6, 4, 5), W('long-short', 8, 6, 4, 5),
      W('symbol-net', 0, 11, 4, 5), W('hour-net', 4, 11, 4, 5), W('r-distribution', 8, 11, 4, 5),
    ] },
  { id: 'risk', name: 'Risk', blurb: 'What you risk on each trade, how deep the drawdowns ran and what could come next.',
    widgets: [
      W('open-summary', 0, 0, 12, 2, { opts: { head: false } }),
      W('max-drawdown', 0, 2, 3, 3), W('streaks', 3, 2, 4, 3), W('next-100', 7, 2, 5, 3),
      W('drawdown-months', 0, 5, 4, 5), W('size-net', 4, 5, 4, 5), W('r-distribution', 8, 5, 4, 5),
      W('worst-day-table', 0, 10, 4, 6), W('risk-setup', 4, 10, 4, 6), W('stop-use', 8, 10, 4, 3), W('risk-per-trade', 8, 13, 4, 3),
    ] },
  { id: 'premarket', name: 'Before the open', session: 'premarket', blurb: 'Get ready: the market, your rules, your checklist and what you already hold.',
    widgets: [
      W('open-summary', 0, 0, 12, 2, { opts: { head: false } }),
      W('market-context', 0, 2, 4, 6), W('market-indexes', 4, 2, 4, 6), W('today-note', 8, 2, 4, 6),
      W('checklist-today', 0, 8, 4, 8), W('my-rules', 4, 8, 4, 8), W('goals', 8, 8, 4, 5), W('notices', 8, 13, 4, 3),
    ] },
  { id: 'after-close', name: 'After the close', session: 'postclose', blurb: 'Review the day: what you made, the trades behind it and your note.',
    widgets: [
      W('week-strip', 0, 0, 12, 3),
      W('recent-trades', 0, 3, 4, 7), W('daily-pnl', 0, 10, 4, 6),
      W('day-recap', 4, 3, 4, 7), W('emotion-net', 4, 10, 4, 6), W('today-note', 8, 3, 4, 7), W('mistake-cost', 8, 10, 4, 6),
    ] },
  { id: 'review', name: 'Review', blurb: 'This period against the last, month by month, with your best and worst trades.',
    widgets: [
      W('period-compare', 0, 0, 5, 4), W('goals', 5, 0, 4, 4), W('profitable-days', 9, 0, 3, 4),
      W('monthly-pnl', 0, 4, 4, 6), W('monthly-table', 4, 4, 4, 6), W('mistake-cost', 8, 4, 4, 6),
      W('best-trades', 0, 10, 4, 6), W('worst-trades', 4, 10, 4, 6), W('week-review', 8, 10, 4, 6),
    ] },
  // The market and the trading side by side: the Breadth page's heat map and the Charts board's market widgets beside
  // how you trade in each kind of market. One board ties the three sections together.
  { id: 'insights', name: 'Insights', blurb: 'The whole Insights page as a board: edge score, playbook, exits, taxes and your track record.',
    widgets: [W('insights-page', 0, 0, 12, 16)] },
  { id: 'market', name: 'Market and my trading', blurb: 'The tape you traded in: breadth, the regime and the indexes, beside how you do in each kind of market.',
    widgets: [
      W('market-breadth', 0, 0, 12, 5),
      W('market-context', 0, 5, 4, 6), W('market-indexes', 4, 5, 4, 6), W('regime-net', 8, 5, 4, 6),
      W('daily-pnl', 0, 11, 4, 5), W('regime-win-rate', 4, 11, 4, 5), W('regime-expectancy', 8, 11, 4, 5),
    ] },
  { id: 'psychology', name: 'Psychology', blurb: 'What mistakes and feelings cost, and whether planned trades do better.',
    widgets: [
      W('mistake-cost', 0, 0, 4, 8), W('emotion-net', 4, 0, 4, 8),
      W('after-result', 8, 0, 4, 4), W('day-load', 8, 4, 4, 4),
      W('plan-linked', 0, 8, 4, 4), W('result-split', 4, 8, 4, 4), W('first-vs-later', 8, 8, 4, 4),
      W('routine-consistency', 0, 12, 6, 4), W('my-rules', 6, 12, 6, 4),
    ] },
  { id: 'swing', name: 'Swing trader', blurb: 'Multi-day holds: your book over the chart, with hold time, setups and the month.',
    widgets: [
      W('open-book', 0, 0, 8, 7), W('chart', 0, 7, 8, 9),
      W('hold-expectancy', 8, 0, 4, 5), W('setup-expectancy', 8, 5, 4, 6), W('monthly-pnl', 8, 11, 4, 5),
    ] },
  { id: 'day', name: 'Day trader', blurb: 'Built around the session: time of day, first trades and the day itself.',
    widgets: [
      ...tiles('net-pnl', 'win-rate', 'expectancy', 'payoff'),
      W('trade-log', 0, 3, 8, 8), W('hour-expectancy', 8, 3, 4, 5),
      W('daily-pnl', 0, 11, 4, 5), W('hour-trades', 4, 11, 4, 5), W('first-vs-later', 8, 8, 4, 4), W('day-load', 8, 12, 4, 4),
    ] },
  { id: 'options', name: 'Options trader', blurb: 'Strategy, direction and the names your options money comes from.',
    widgets: [
      W('options-net', 0, 0, 4, 3), W('options-win-rate', 4, 0, 4, 3), W('options-quality', 8, 0, 4, 3, { title: 'Options profit factor' }),
      W('options-curve', 0, 3, 8, 7), W('options-direction', 8, 3, 4, 7),
      W('options-strategy-table', 0, 10, 4, 6), W('options-underlying', 4, 10, 4, 6), W('options-monthly', 8, 10, 4, 6),
    ] },
  { id: 'prop', name: 'Prop firm challenge', blurb: 'Stay inside the rules: drawdown, daily results and consistency.',
    widgets: [
      ...tiles('max-drawdown', 'profitable-days', 'avg-day', ['drawdown-ahead', 'Drawdown risk']),
      W('equity-curve', 0, 3, 8, 7), W('my-rules', 8, 3, 4, 7),
      W('daily-pnl', 0, 10, 4, 6), W('drawdown-months', 4, 10, 4, 6), W('checklist-today', 8, 10, 4, 6),
    ] },
  { id: 'bleeding', name: 'Stop the bleeding', blurb: 'Find and cut what costs you money.',
    widgets: [
      ...tiles('max-drawdown', ['best-worst', 'Best and worst'], 'avg-day', ['win-rate-needed', 'Win rate needed']),
      W('mistake-cost', 0, 3, 4, 6), W('symbol-losers', 4, 3, 4, 6), W('worst-day-table', 8, 3, 4, 6),
      W('worst-trades', 0, 9, 4, 7), W('stop-use', 4, 9, 4, 3), W('after-result', 4, 12, 4, 4), W('weekday-expectancy', 8, 9, 4, 7),
    ] },
  { id: 'edge-real', name: 'Is my edge real?', blurb: 'Honest numbers: whether the edge is holding, and what the next hundred trades could look like.',
    widgets: [
      W('expectancy-range', 0, 0, 6, 3), W('next-100', 6, 0, 6, 3),
      W('r-curve', 0, 3, 6, 7), W('expectancy-range-setup', 6, 3, 6, 7),
      W('rolling-expectancy', 0, 10, 4, 6), W('rolling-win-rate', 4, 10, 4, 6), W('monthly-expectancy', 8, 10, 4, 6),
    ] },
])
export const presetById = id => PRESETS.find(p => p.id === id) || null
