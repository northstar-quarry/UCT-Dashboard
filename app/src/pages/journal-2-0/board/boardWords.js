// The sentences a board widget can say, and the rule for the one about filters. No React.
export const LOADING_SENTENCE = 'Loading'
export const FAILED_SENTENCE = 'This widget could not load.'
// The whole board could not be read: why, and the one "Try again", stand above it (BoardLead).
export const NOT_LOADED = "Couldn't load."
// From a widget in a window of its own: the chart's settings, its search and the ticker window belong to the page itself.
export const OPENED_THERE = 'That opened in the main window.'
export const THE_FIGURES = "this board's figures"
// The first empty widget on a board says why; the others need only say this.
export const NOTHING_YET = 'Nothing to show'
export const FILTERED_OUT = 'No closed trades in this range match this board’s filters.'
// A board filter the widget's data has no field for (a day has no side) is said, never silently skipped.
export const NOT_APPLIED = names => `Not filtered by ${names.join(' or ')}: this widget's data has none.`
const SCOPE_WORDS = { symbol: 'symbol', sides: 'side', setups: 'setup', mistakes: 'mistake', emotions: 'feeling' }

export function unappliedScope(asked, applied) {
  const a = asked && typeof asked === 'object' ? asked : {}
  const got = applied && typeof applied === 'object' ? applied : {}
  return Object.keys(a).filter(k => SCOPE_WORDS[k] && !(k in got)).map(k => SCOPE_WORDS[k])
}
// The board engine answers with example numbers until the member has this many closed trades, shares and options in all accounts together:
// `SAMPLE_BELOW` in widget_engine/run.py (tests/test_journal_board_catalogue.py compares the two). Until 2026-12-31 the board said "until you
// log trades", and a member's first trade changed nothing.
export const SAMPLE_BELOW = 5
export const EXAMPLE_NOTE = `Example numbers until you have ${SAMPLE_BELOW} closed trades`
const YOURS = `Yours replace them once you have ${SAMPLE_BELOW} closed trades.`
export const EXAMPLE_HINT = `Example numbers. ${YOURS}`
export const THESE_ARE_EXAMPLES = `These are example numbers. ${YOURS}`
