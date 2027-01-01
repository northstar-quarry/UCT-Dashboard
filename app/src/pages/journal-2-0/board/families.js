// The list in Customize, by the KIND of widget. Most widgets look at the trades one way (by setup, by weekday, as one
// figure) and differ only in what they count: they are one row that unfolds, and a widget of such a kind can be turned
// into another of its kind in its settings ("Show"). A row that is a plain type is a widget of its own. Every widget
// stands in exactly one row (families.test.js); a stored board keeps the types themselves, so nothing here is ever
// written down. A part of the list that is not here (Market) is short enough to be listed as it is.
const kind = (id, name, blurb, of) => Object.freeze({ id, name, blurb, of: Object.freeze(of.map(([type, label]) => Object.freeze({ type, label }))) })

export const SHELF = Object.freeze({
  Journal: [
    'trade-log',
    kind('open', 'Open book', 'What you hold now: every position, or one line that sums it up.', [['open-book', 'Every position'], ['open-summary', 'In one line']]),
    kind('calendar', 'Calendar', 'Your results day by day.', [['month-calendar', 'The month'], ['week-strip', 'This week']]),
    'goals',
    'checklist-today',
    'my-rules',
    'today-note',
    'coach-strip',
    'notices',
    kind('compass', 'Compass', 'Talk to your coach, or read what it wrote about your trading.', [
      ['coach-chat', 'Chat'], ['day-recap', 'Day recap'], ['week-review', 'Week in review'], ['trader-profile', 'What it knows about you'],
    ]),
    'my-metrics',
    kind('page', 'A whole page', 'The Notebook, Insights or another page of the Journal, on your board.', [
      ['notebook-page', 'Notebook'], ['insights-page', 'Insights'], ['compass-page', 'Compass'], ['accounts-page', 'Accounts'], ['community-page', 'Community'],
    ]),
  ],
  Performance: [
    'results',
    kind('one-figure', 'One figure', 'Net P&L, win rate, profit factor or another, large on a card of its own.', [
      ['net-pnl', 'Net P&L'], ['win-rate', 'Win rate'], ['profit-factor', 'Profit factor'], ['expectancy', 'Expectancy'], ['total-r', 'Total R'],
      ['avg-win-loss', 'Average win and loss'], ['payoff', 'Payoff ratio'], ['best-worst', 'Best and worst trade'], ['trade-count', 'Trades, wins and losses'],
      ['avg-hold', 'Average hold'], ['avg-day', 'Average day'], ['profitable-days', 'Profitable days'], ['gross-net', 'Gross, fees and net'],
    ]),
    kind('curve', 'Equity curve', 'The running total of your closed trades.', [['equity-curve', 'In dollars'], ['r-curve', 'In R']]),
    kind('by-day', 'By day', 'What each day made.', [['daily-pnl', 'Net P&L'], ['r-daily', 'R'], ['day-heat', 'Net P&L, as a calendar']]),
    kind('by-month', 'By month', 'What each month made, and how.', [
      ['monthly-pnl', 'Net P&L'], ['monthly-win-rate', 'Win rate'], ['monthly-expectancy', 'Expectancy (R)'], ['monthly-table', 'Side by side'],
    ]),
    kind('trades', 'Trades', 'A short list of your closed trades.', [['recent-trades', 'The most recent'], ['best-trades', 'The best'], ['worst-trades', 'The worst']]),
    'period-compare',
    'result-split',
    'accounts',
  ],
  Edge: [
    kind('by-setup', 'By setup', 'How each of your setups does.', [
      ['setup-net', 'Net P&L'], ['setup-win-rate', 'Win rate'], ['setup-expectancy', 'Expectancy (R)'], ['setup-payoff', 'Payoff ratio'],
      ['setup-profit-factor', 'Profit factor'], ['return-setup', 'Average return'], ['sqn-setup', 'System quality'], ['expectancy-range-setup', 'Expectancy range'],
      ['exit-setup', 'Exit quality'], ['setup-table', 'Side by side'],
    ]),
    kind('by-symbol', 'By symbol', 'How you do in each symbol.', [
      ['symbol-net', 'The most profitable'], ['symbol-losers', 'The ones that cost the most'], ['symbol-expectancy', 'Expectancy (R)'], ['symbol-table', 'Side by side'],
    ]),
    'long-short',
    kind('by-hour', 'By hour opened', 'By the time of day a trade was opened, Eastern time.', [
      ['hour-net', 'Net P&L'], ['hour-win-rate', 'Win rate'], ['hour-expectancy', 'Expectancy (R)'], ['hour-trades', 'How many trades'],
    ]),
    kind('by-weekday', 'By weekday', 'How each day of the week goes.', [
      ['weekday-net', 'Net P&L'], ['weekday-win-rate', 'Win rate'], ['weekday-expectancy', 'Expectancy (R)'], ['day-result', 'Profitable days and average day'], ['worst-day-table', 'Worst trade'],
    ]),
    kind('by-hold', 'By hold time', 'By how long a trade was held.', [
      ['hold-net', 'Net P&L'], ['hold-win-rate', 'Win rate'], ['hold-expectancy', 'Expectancy (R)'], ['exit-hold', 'Exit efficiency'],
    ]),
    kind('by-regime', 'By market regime', 'How you do in each kind of market.', [['regime-net', 'Net P&L'], ['regime-win-rate', 'Win rate'], ['regime-expectancy', 'Expectancy (R)']]),
    kind('rolling', 'Over your last trades', 'Whether your edge is getting better: the figure over your last trades, day by day.', [
      ['rolling-expectancy', 'Expectancy'], ['rolling-win-rate', 'Win rate'], ['rolling-profit-factor', 'Profit factor'], ['rolling-payoff', 'Payoff ratio'],
      ['rolling-r', 'Expectancy (R)'], ['rolling-edge-long', 'Expectancy, over 50 trades'],
    ]),
    'r-distribution',
    'r-vs-pnl',
    kind('edge-figure', 'Edge in one figure', 'How strong your edge is, and how sure you can be of it.', [
      ['win-rate-needed', 'Win rate you need'], ['expectancy-range', 'Expectancy range'], ['exit-efficiency', 'Exit efficiency'], ['sqn', 'System quality'], ['profit-concentration', 'Profit concentration'],
    ]),
    'origin-table',
  ],
  Risk: [
    kind('risk-figure', 'Risk in one figure', 'Drawdown, streaks, risk per trade or another, large on a card of its own.', [
      ['max-drawdown', 'Max drawdown'], ['streaks', 'Streaks'], ['risk-per-trade', 'Risk per trade'], ['risk-variation', 'Risk consistency'], ['excursions', 'Best and worst point'],
      ['next-100', 'The next 100 trades'], ['drawdown-ahead', 'Drawdown to expect'], ['recovery-factor', 'Recovery factor'], ['kelly', 'Kelly size'],
      ['sharpe', 'Sharpe ratio'], ['sortino', 'Sortino ratio'], ['day-swing', 'Day-to-day swing'], ['days-open', 'Average days open'],
    ]),
    kind('risk-month', 'Drawdown by month', 'How deep each month went, and how steady it was.', [['drawdown-months', 'Drawdown'], ['steadiness-month', 'Steadiness']]),
    kind('risk-by-setup', 'Risk by setup', 'What you risk on each setup, and what could come of it.', [
      ['risk-setup', 'Risk per trade'], ['risk-variation-setup', 'Risk consistency'], ['next-100-setup', 'The next 100 trades'],
    ]),
    kind('by-size', 'By position size', 'Whether your bigger positions do better than your smaller ones.', [['size-net', 'Net P&L'], ['size-win-rate', 'Win rate'], ['size-expectancy', 'Expectancy (R)']]),
    'stop-use',
    'loss-chance-side',
  ],
  Psychology: [
    kind('mistakes', 'Mistakes', 'What your mistakes cost, and which come back.', [['mistake-cost', 'What each one cost'], ['mistake-count', 'How often'], ['mistake-expectancy', 'Expectancy (R)']]),
    kind('feelings', 'Feelings', 'How trades go by what you felt.', [['emotion-net', 'Net P&L'], ['emotion-win-rate', 'Win rate'], ['emotion-table', 'Side by side']]),
    'plan-linked',
    kind('after', 'After a win and after a loss', 'How your next trade goes.', [['after-result', 'Side by side'], ['after-result-net', 'Net P&L']]),
    'first-vs-later',
    kind('busy', 'Quiet days against busy days', 'Whether more trades in a day helps.', [['day-load', 'Side by side'], ['day-load-net', 'Net P&L']]),
    kind('rules', 'Rules followed', 'How well you keep to your own rules.', [['plan-followed', 'As one figure'], ['plan-followed-setup', 'By setup'], ['plan-followed-month', 'By month']]),
    kind('routines', 'Routines', 'How steadily you keep your routines.', [['routine-consistency', 'As one figure'], ['routine-table', 'Each routine']]),
    'mood-day',
    'note-day',
    kind('notes', 'Notes', 'How much you write, and where.', [['notes-month', 'By month'], ['notes-folder', 'By folder']]),
  ],
  Options: [
    kind('options-figure', 'Options in one figure', 'What your options trades make.', [['options-net', 'Net P&L'], ['options-win-rate', 'Win rate'], ['options-quality', 'Profit factor and expectancy']]),
    'options-curve',
    kind('options-by-strategy', 'Options by strategy', 'Which option strategies pay.', [['options-strategy', 'Net P&L'], ['options-strategy-table', 'Side by side']]),
    'options-underlying',
    'options-direction',
    'options-monthly',
  ],
})

const KINDS = Object.freeze(Object.values(SHELF).flat().filter(r => typeof r === 'object'))
const PLACE = new Map(Object.entries(SHELF).flatMap(([group, rows]) => rows.flatMap(r => (typeof r === 'string' ? [[r, { group, kind: null }]] : r.of.map(o => [o.type, { group, kind: r }])))))

/** The kind a type is one of (`{ id, name, blurb, of: [{ type, label }] }`), or null for a widget of its own. */
export const kindOfType = type => PLACE.get(type)?.kind || null
/** The part of the list a type is in, where the list says (a piece of the Journal or of the market has its own group). */
export const shelfGroup = type => PLACE.get(type)?.group || null
export { KINDS }
