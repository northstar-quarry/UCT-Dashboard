// Board widgets that are a piece of the Journal itself (the trade log, the open book, the month)
// instead of a number the engine works out. Each is the SAME component its own Journal page draws,
// with the same data and the same actions, so nothing is computed twice.
// `follows`: it reads closed trades, so the board's one filter bar is its filter (lib/boardScope.js); it draws none
// of its own. `ownDates`: it follows everything but the range (the calendar turns its own months).
// `unfiltered`: it lists trades or positions the bar cannot narrow, and says so while the bar is narrowing the rest.
// `openNow`: what is open now. The bar's side, setup and symbol narrow it; a mistake or a feeling belongs to a closed
// trade, so while one is chosen it says it is not filtered. `RETIRED`: a type the board no longer has -> what it became.
// The components are bound in PartWidget.jsx; parts.test.js holds the two lists together.
export const PARTS_GROUP = 'Journal'
// The market beside the trading: the SAME widgets the Charts board and the Breadth page draw (breadth heat map,
// market context, the indexes), so a journal board reads the tape it was traded in. They keep
// their own data and settings; a widget's own choices (hidden tiles, tile style) are saved in the board widget's opts.
export const MARKET_GROUP = 'Market'
// A widget the member built themselves in the Notebook's widget builder ("Build your own"). The board stores
// only which one (`opts.defId`) and its name; the engine runs the member's saved plan, their newest revision.
export const SAVED_TYPE = 'saved'
export const SAVED_GROUP = 'My widgets'
export const SAVED = Object.freeze({ id: SAVED_TYPE, name: 'My widget', group: SAVED_GROUP, saved: true, w: 6, h: 6, minW: 3, minH: 3,
  blurb: 'A widget you built yourself.' })
export const BUILD_HREF = '/journal/notebook'
export const PARTS = Object.freeze([
  { id: 'trade-log', name: 'Trade log', group: PARTS_GROUP, part: 'trade-log', follows: true, w: 12, h: 12, minW: 6, minH: 6,
    blurb: 'Every closed trade, sortable, with its setup, tags and review.' },
  { id: 'open-book', name: 'Open book', group: PARTS_GROUP, part: 'open-book', ownRange: true, follows: true, openNow: true, phoneFirst: 340, w: 12, h: 10, minW: 6, minH: 6,
    blurb: 'Your open positions with live prices, stops, risk and the account.' },
  { id: 'open-summary', name: 'Open book summary', group: PARTS_GROUP, part: 'open-summary', ownRange: true, follows: true, openNow: true, w: 12, h: 3, minW: 4, minH: 2,
    blurb: 'What is open now in one strip: positions, value, risk to your stops, heat and open P&L.' },
  { id: 'month-calendar', name: 'Calendar', group: PARTS_GROUP, part: 'month-calendar', follows: true, ownDates: true, w: 12, h: 13, minW: 6, minH: 8,
    blurb: 'The month day by day: results, trade counts and your notes.' },
  { id: 'coach-strip', name: 'What stands out', group: PARTS_GROUP, part: 'coach-strip', ownRange: true, w: 12, h: 3, minW: 4, minH: 2,
    blurb: 'Nudges, reviews waiting for you and anything your coach has flagged.' },
  { id: 'week-strip', name: 'This week', group: PARTS_GROUP, part: 'week-strip', ownRange: true, unfiltered: true, w: 12, h: 4, minW: 6, minH: 3,
    blurb: 'The week so far, day by day.' },
  { id: 'goals', name: 'Goals', group: PARTS_GROUP, part: 'goals', ownRange: true, w: 6, h: 6, minW: 3, minH: 3,
    blurb: 'What you want to make in a day, a week, a month or a year, and how far you are.' },
  { id: 'checklist-today', name: 'Today\'s checklist', group: PARTS_GROUP, part: 'checklist-today', ownRange: true, w: 6, h: 6, minW: 4, minH: 3,
    blurb: 'Your routine for the day, ticked off as you go.' },
  { id: 'my-rules', name: 'My rules', group: PARTS_GROUP, part: 'my-rules', ownRange: true, w: 6, h: 6, minW: 4, minH: 3,
    blurb: 'The rules you trade by, in front of you.' },
  { id: 'today-note', name: 'Today\'s note', group: PARTS_GROUP, part: 'today-note', ownRange: true, w: 6, h: 6, minW: 4, minH: 3,
    blurb: 'Your note for the day, the same one as in the Calendar and the Notebook.' },
  { id: 'notices', name: 'Notices', group: PARTS_GROUP, part: 'notices', ownRange: true, w: 6, h: 4, minW: 4, minH: 2,
    blurb: 'Earnings and events on the names you hold or watch.' },
  { id: 'my-metrics', name: 'My metrics', group: PARTS_GROUP, part: 'my-metrics', follows: true, w: 12, h: 10, minW: 6, minH: 5,
    blurb: 'The cards and custom KPIs you set up on Insights, as you left them.' },
  { id: 'week-review', name: 'Week in review', group: PARTS_GROUP, part: 'week-review', ownRange: true, w: 6, h: 10, minW: 4, minH: 4,
    blurb: 'The latest weekly review Compass wrote: what worked, what did not, what to focus on.' },
  { id: 'day-recap', name: 'Day recap', group: PARTS_GROUP, part: 'day-recap', ownRange: true, w: 6, h: 8, minW: 4, minH: 4,
    blurb: 'The latest end-of-day recap Compass wrote.' },
  { id: 'insights-page', name: 'Insights', group: PARTS_GROUP, part: 'insights-page', follows: true, w: 12, h: 14, minW: 6, minH: 6,
    blurb: 'The whole Insights page: edge score, equity curve, playbook, exit quality, psychology, tax and track record.' },
  { id: 'coach-chat', name: 'Compass chat', group: PARTS_GROUP, part: 'coach-chat', ownRange: true, icon: 'compass', w: 6, h: 14, minW: 4, minH: 6,
    blurb: 'Talk to your coach: ask about your trades, a setup or the day, by typing or by voice.' },
  { id: 'trader-profile', name: 'What Compass knows about you', group: PARTS_GROUP, part: 'trader-profile', ownRange: true, icon: 'user', w: 6, h: 8, minW: 4, minH: 4,
    blurb: 'Your trader profile, which the coach reads before every answer. Edit it or clear it.' },
  // `ownWindow: false`: what its editor opens (the "/" list, a block's menu, the handle beside a line) belongs to the page it runs in.
  { id: 'notebook-page', name: 'Notebook', group: PARTS_GROUP, part: 'notebook-page', ownRange: true, ownWindow: false, icon: 'journal', w: 12, h: 16, minW: 6, minH: 8,
    blurb: 'Your whole Notebook: notes, folders, search and templates. Alone on a board it fills the screen.' },
  { id: 'compass-page', name: 'Compass, all of it', group: PARTS_GROUP, part: 'compass-page', ownRange: true, w: 12, h: 14, minW: 6, minH: 6,
    blurb: 'Your coach: chat, the overview, reviews and recaps with their history, and your trader profile.' },
  { id: 'accounts-page', name: 'Accounts', group: PARTS_GROUP, part: 'accounts-page', ownRange: true, w: 12, h: 12, minW: 6, minH: 6,
    blurb: 'Your accounts, the brokerage connection, goals and the account comparison.' },
  { id: 'chart', name: 'Chart', group: MARKET_GROUP, part: 'chart', ownRange: true, market: true, chart: true, icon: 'chart', w: 8, h: 10, minW: 4, minH: 6,
    blurb: 'Your chart from the Charts board, with your indicators, drawings and settings. Click a position or a trade and it shows it, with your entry, exit and stop.' },
  { id: 'market-breadth', name: 'Market breadth', group: MARKET_GROUP, part: 'market-breadth', ownRange: true, market: true, icon: 'breadth', w: 12, h: 6, minW: 4, minH: 4,
    blurb: 'The Breadth monitor\'s heat map for today: health, exposure, highs and lows, moving averages.' },
  { id: 'market-context', name: 'Market context', group: MARKET_GROUP, part: 'market-context', ownRange: true, market: true, icon: 'markets', w: 4, h: 6, minW: 3, minH: 4,
    blurb: 'The regime, exposure and breadth readings from the morning wire, as on the Charts board.' },
  { id: 'regime', name: 'Market regime', group: MARKET_GROUP, part: 'regime', ownRange: true, market: true, w: 6, h: 4, minW: 4, minH: 3,
    blurb: 'What kind of market it is today.' },
  { id: 'market-indexes', name: 'Indexes', group: MARKET_GROUP, part: 'market-indexes', ownRange: true, market: true, icon: 'chart', w: 4, h: 6, minW: 3, minH: 3,
    blurb: 'The major indexes, futures and crypto, live.' },
  { id: 'community-page', name: 'Community', group: PARTS_GROUP, part: 'community-page', ownRange: true, w: 12, h: 12, minW: 6, minH: 6,
    blurb: 'Traders who share their record, and what they hold.' },
].map(Object.freeze))
// Three widgets worked out the open book a second time, and one the month's goal: they could disagree with what replaced them.
// A widget that is only no longer offered is not here: it stays in catalogue.json as `old`, and on the boards that have it.
export const RETIRED = Object.freeze({ 'open-risk': 'open-summary', 'open-pnl': 'open-summary', 'open-positions': 'open-book', goal: 'goals' })
