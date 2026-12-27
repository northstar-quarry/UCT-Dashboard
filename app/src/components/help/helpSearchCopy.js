// The words of "Search help" inside the Help menu (2026-12-26). One place, so the view and its tests agree.
export const HELP_SEARCH_TITLE = 'Search help'
export const SEARCH_LABEL = 'Search the help answers'
export const SEARCH_PLACEHOLDER = 'Search answers'
export const SEARCH_HERE = 'About this page'
export const SEARCH_HINT = 'Type a word or two, like chart, alert or billing.'
export const SEARCH_NONE = 'No answer for that yet.'
export const SEARCH_FAILED = 'We couldn’t load the answers.'
export const SEARCH_RETRY = 'Try again'
export const SEARCH_ASK_LEAD = 'Not what you need?'
export const SEARCH_ASK = 'Ask a question'
export const SEARCH_ALL = 'See every answer on the Support page'
/** Said politely as results change: "3 answers", "1 answer", "No answer for that yet." */
export const resultsLine = (n) => (n > 0 ? `${n} ${n === 1 ? 'answer' : 'answers'}` : SEARCH_NONE)
