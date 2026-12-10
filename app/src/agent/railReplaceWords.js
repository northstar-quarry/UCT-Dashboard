// The chart rail's REPLACE words, in a module of their own so the rail (chartRail.js) and the grid screen (multiChart.js) read
// the SAME words without importing each other (chartRail imports multiChart; multiChart must not import chartRail).
// Moved verbatim from chartRail.js — see the rail for how each clause is read.
export const RAIL_REPLACE = /\b(?:replace|replacing|replaced|instead|swap(?:ping)? out|swap (?:the |my )?(?:tickers?|symbols?|charts?)\b|swap \$?[A-Za-z]{1,5} (?:and|with) |get rid of|switch (?:out|over)|change (?:the |my |that |this |both |all )?(?:\w+ )?(?:chart|charts|one|ones|symbol|ticker)s?\b(?!\s+layout)|(?:change|switch|turn|flip) (?:the |my |that |this )?(?:\w+ )?(?:chart |one )?(?:to|into) \$?[A-Za-z]{1,5}\b)/i
