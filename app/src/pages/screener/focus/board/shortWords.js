// A setup's words where a list is narrow. The full ones are the contract's (rsRows.js) and stay in the row's own text and
// title; these are drawn in their place by CSS alone (Board.module.css, `data-short`), so nothing is ever cut mid-word.
const SHORT = [
  [/^Uptrend, no setup$/, 'Uptrend'],
  [/^Pullback to the (\d+)-day, tight range$/, '$1-day, tight'],
  [/^Pullback to the (\d+)-day$/, '$1-day pullback'],
  [/^Below its (\d+)-day line$/, 'Below $1-day'],
  [/^At pivot, tight range$/, 'At pivot, tight'],
  [/^(\d+)% below its high$/, '$1% off high'],
  [/^RS high yesterday$/, 'RS high 1d ago'],
  [/^(.+) ([\d,]+) sessions ago$/, '$1 $2d ago'],
]
// The base library's plain names (plainWords.js PLAIN_STRUCTURE_NAMES) that are longer than such a list has room for.
const BASES = {
  'Early entry inside a cup (3-C)': '3-C entry',
  'Early entry low in a base': 'Low entry',
  'Pullback through the 9- and 20-day avgs': 'EMA pullback',
  'Dip below the range floor, then reclaimed': 'Range reclaim',
  'Three tight weekly closes': '3 tight weeks',
  'Breaking down in a downtrend': 'Breaking down',
  'Short boxy base': 'Boxy base',
  'Breakout above its highest monthly high': 'Monthly high',
  'Long, shallow rounded base': 'Rounded base',
  'Double bottom with a higher second low': 'Double bottom',
  'Price box with a set ceiling and floor': 'Price box',
  'Up day on more volume than recent selling': 'Volume up day',
  'Big gap up that held': 'Gap up held',
  'Exhaustion run after a long advance': 'Exhaustion run',
  'Uptrend: higher highs and lows': 'Uptrend',
  'Downtrend: lower highs and lows': 'Downtrend',
}
// The narrowest list that still has the column (a laptop's: about 90 pixels) cuts these even so, and so does a distance beside them.
const TIGHT = {
  'Cup with Handle': 'Cup & handle',
  'Ascending Base': 'Rising base',
  'Volatility Contraction': 'VCP',
  'Parabolic Extension': 'Parabolic',
  'Stage 2 Breakout': 'Stage 2',
  'Range narrowing': 'Narrowing',
  'Range widening': 'Widening',
  'No structure read': 'No structure',
}
// An exit warning is its name there; how old it is stays in the title.
const WARNED = /^(Quick Break|Quicksand|Grateful Dead)\b.* (?:today|yesterday|ago)$/
/** The fewest words, for those two alone, or null when the shorter ones fit it. */
export function tightWords(words) {
  if (/^No trades /.test(words || '')) return 'No trades'
  const warned = WARNED.exec(words || '')
  if (warned) return warned[1]
  return Object.hasOwn(TIGHT, words || '') ? TIGHT[words] : null
}
/** The shorter words, or null when these are short enough as they are. */
export function shortWords(words) {
  if (Object.hasOwn(BASES, words || '')) return BASES[words]
  const rule = SHORT.find(([re]) => re.test(words || ''))
  return rule ? words.replace(...rule) : null
}
