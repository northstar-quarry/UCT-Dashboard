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
export const FILTERED_OUT = 'No closed share trades in this range match this board’s filters.'
// A board filter the widget's data has no field for (a day has no side) is said, never silently skipped.
export const NOT_APPLIED = names => `Not filtered by ${names.join(' or ')}: this widget's data has none.`
const SCOPE_WORDS = { symbol: 'symbol', sides: 'side', setups: 'setup', mistakes: 'mistake', emotions: 'feeling' }

export function unappliedScope(asked, applied) {
  const a = asked && typeof asked === 'object' ? asked : {}
  const got = applied && typeof applied === 'object' ? applied : {}
  return Object.keys(a).filter(k => SCOPE_WORDS[k] && !(k in got)).map(k => SCOPE_WORDS[k])
}
export const EXAMPLE_HINT = 'Example numbers. Yours replace them once you have enough closed trades.'
