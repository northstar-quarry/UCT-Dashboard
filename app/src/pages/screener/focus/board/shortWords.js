// A setup's words where a list is narrow. The full ones are the contract's (rsRows.js) and stay in the row's own text and
// title; these are drawn in their place by CSS alone (Board.module.css, `data-short`), so nothing is ever cut mid-word.
const SHORT = [
  [/^Uptrend, no setup$/, 'Uptrend'],
  [/^Pullback to the (\d+)-day, tight range$/, '$1-day, tight'],
  [/^Pullback to the (\d+)-day$/, '$1-day pullback'],
  [/^Below its (\d+)-day line$/, 'Below $1-day'],
  [/^At pivot, tight range$/, 'At pivot, tight'],
  [/^(\d+)% below its high$/, '$1% off high'],
  [/^(.+) ([\d,]+) sessions ago$/, '$1 $2d ago'],
]
/** The shorter words, or null when these are short enough as they are. */
export function shortWords(words) {
  const rule = SHORT.find(([re]) => re.test(words || ''))
  return rule ? words.replace(...rule) : null
}
