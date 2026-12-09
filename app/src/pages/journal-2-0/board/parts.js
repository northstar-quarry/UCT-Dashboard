// Board widgets that are a piece of the Journal itself (the trade log, the open book, the month)
// instead of a number the engine works out. Each is the SAME component its own Journal page draws,
// with the same data and the same actions, so nothing is computed twice. They keep their own
// controls: the board's filter bar is for the engine's widgets (`ownRange` says so in the UI).
// The components are bound in PartWidget.jsx; parts.test.js holds the two lists together.
export const PARTS_GROUP = 'Journal'
export const PARTS = Object.freeze([
  { id: 'trade-log', name: 'Trade log', group: PARTS_GROUP, part: 'trade-log', ownRange: true, w: 12, h: 12, minW: 6, minH: 6,
    blurb: 'Every closed trade, sortable, with its setup, tags and review.' },
  { id: 'open-book', name: 'Open book', group: PARTS_GROUP, part: 'open-book', ownRange: true, w: 12, h: 10, minW: 6, minH: 6,
    blurb: 'Your open positions with live prices, stops, risk and the account.' },
  { id: 'month-calendar', name: 'Calendar', group: PARTS_GROUP, part: 'month-calendar', ownRange: true, w: 12, h: 13, minW: 6, minH: 8,
    blurb: 'The month day by day: results, trade counts and your notes.' },
].map(Object.freeze))
