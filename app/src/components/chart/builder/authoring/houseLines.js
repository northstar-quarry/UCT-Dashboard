// app/src/components/chart/builder/authoring/houseLines.js
//
// ⭐⭐ (2026-12-12, lane V) WHAT A LINE SAYS ABOUT ITSELF, read off its formula, so a NEW indicator starts out drawn the
// way a chartist would draw it (A2m canary: higher-timeframe lines drawn as slopes 70.0, oscillators with no midline 63.8).
//   - it changes only when a higher timeframe closes: a weekly value holds all week, so it is steps, never a slope that
//     suggests the days in between had values of their own;
//   - it is an oscillator with lines everyone reads it against, the ones UCT's own draw (`nativeRegistry.js`);
//   - it crosses 0 and the crossing means something: a difference, a momentum, a percent change. ⛔ NOT a price, a band or a
//     ratio, whatever their numbers do.
// Pure, and only ever asked of outputs a patch has just made (`applyPatch.js`).

const isNum = (n) => !!n && n.type === 'num'
const HIGHER = new Set(['tf', 'tf_live', 'tf_merge'])
/** Calls whose answer moves only when an argument does. */
const POINTWISE = new Set(['abs', 'min', 'max', 'nz', 'na', 'round', 'floor', 'ceil', 'sign', 'sqrt', 'ln', 'log10', 'exp', 'pow'])

const holds = (n) => {                              // 'step' | 'const' | 'moves'
  if (isNum(n)) return 'const'
  if (!n || typeof n !== 'object') return 'moves'
  if (HIGHER.has(n.type)) return 'step'
  if (n.type === 'offset' || n.type === 'op' || (n.type === 'call' && POINTWISE.has(n.name))) {
    const kinds = (n.args || []).map(holds)
    return kinds.includes('moves') ? 'moves' : kinds.includes('step') ? 'step' : 'const'
  }
  return 'moves'
}
/** Does this value change only when a higher timeframe's bar closes? */
export const changesOnlyOnHigherClose = (tree) => holds(tree) === 'step'

const PRICES = new Set(['open', 'high', 'low', 'close'])
/** An average or an extreme of x is the same kind of number as x. */
const KEEPS = new Set(['sma', 'ema', 'rma', 'wma', 'hma', 'alma', 'median', 'highest', 'lowest', 'nz', 'valuewhen', 'percentileNearestRank',
  'percentileLinearInterpolation'])
const AVERAGES = new Set(['sma', 'ema', 'rma', 'wma', 'hma', 'alma', 'median', 'sum', 'cum', 'cumSince', 'nz'])
const LEVELS = new Set(['avwap', 'vwap', 'vwapAnchor', 'vwapOf', 'donchianLower', 'donchianMiddle', 'donchianUpper', 'ichimokuKijun',
  'ichimokuSpanA', 'ichimokuSpanB', 'ichimokuTenkan', 'openingRangeHigh', 'openingRangeLow', 'sessionHigh', 'sessionLow', 'sessionOpen',
  'pivothigh', 'pivotlow'])
const WIDTHS = new Set(['atr', 'atrPine', 'stdev', 'dev'])
const FIFTY = new Set(['rsi', 'stoch', 'stochPine', 'mfi', 'mfiPine', 'percentrank'])
const SIGNED = new Set(['macd', 'change', 'cci', 'bop', 'rci', 'sign'])
const WRAPS = new Set(['tf', 'tf_live', 'tf_merge', 'sym', 'offset'])

/** 'level' a price | 'width' a distance in price | 'volume' | 'fifty' 0 to 100 | 'ratio' | null. */
function kindOf(n) {
  if (!n || typeof n !== 'object') return null
  if (n.type === 'series') return PRICES.has(n.name) ? 'level' : n.name === 'volume' ? 'volume' : null
  if (WRAPS.has(n.type)) return kindOf((n.args || [])[0])
  if (n.type === 'call') {
    if (KEEPS.has(n.name)) return kindOf((n.args || [])[0])
    if (n.name === 'exp') return 'ratio'           // a compounded return, `exp(sum(ln(a / b)))`
    return LEVELS.has(n.name) ? 'level' : WIDTHS.has(n.name) ? 'width' : FIFTY.has(n.name) ? 'fifty' : null
  }
  if (n.type !== 'op') return null
  const [a, b] = n.args || []
  if (n.name === '*' || n.name === '/') {
    if (isNum(b)) return kindOf(a) === 'level' && n.name === '*' ? null : kindOf(a)
    if (isNum(a) && n.name === '*') return kindOf(b) === 'level' ? null : kindOf(b)
    return n.name === '/' && kindOf(a) && kindOf(a) === kindOf(b) ? 'ratio' : null
  }
  if (n.name === '-' || n.name === '+') {
    const [x, y] = [kindOf(a), kindOf(b)]
    if (x === 'level' && y === 'level') return n.name === '-' ? 'width' : 'sum'
    if (x === 'level' && y === 'width') return 'level'
    if (x === 'width' && y === 'level' && n.name === '+') return 'level'
    return x === y && x !== 'sum' ? x : x === 'sum' && y === 'level' ? 'sum' : null
  }
  return null
}

/** Is this value measured from 0, so that its sign is the reading? */
export function signIsTheReading(n) {
  if (!n || typeof n !== 'object') return false
  const args = n.args || []
  if (WRAPS.has(n.type)) return signIsTheReading(args[0])
  if (n.type === 'call' && (n.name === 'ln' || n.name === 'log10')) return kindOf(args[0]) === 'ratio'
  if (n.type === 'call') return SIGNED.has(n.name) || (AVERAGES.has(n.name) && signIsTheReading(args[0]))
  if (n.type !== 'op') return false
  const [a, b, c] = args
  if (n.name === 'u-') return signIsTheReading(a)
  if (n.name === '*') return (isNum(a) && a.value > 0 && signIsTheReading(b)) || (isNum(b) && b.value > 0 && signIsTheReading(a))
  if (n.name === '/') return signIsTheReading(a) && !signIsTheReading(b)
  if (n.name === '+') return signIsTheReading(a) && signIsTheReading(b)
  if (n.name === '?:') return [b, c].every((x) => signIsTheReading(x) || (isNum(x) && x.value === 0)) && [b, c].some(signIsTheReading)
  if (n.name !== '-') return false
  if (isNum(b)) {
    // a percent change (`x / y - 1`, `x / y * 100 - 100`), or a 0 to 100 reading measured from its middle
    const scaled = a && a.type === 'op' && a.name === '*' && isNum(a.args[1]) ? [a.args[0], a.args[1].value] : [a, 1]
    return (kindOf(scaled[0]) === 'ratio' && b.value === scaled[1]) || (kindOf(a) === 'fifty' && b.value === 50)
  }
  if (signIsTheReading(a) && signIsTheReading(b)) return true     // a line less its own signal
  const k = kindOf(a)
  return k !== null && k !== 'sum' && k === kindOf(b)
}

/** ⛔ UCT's own indicators' lines, railed against them (`houseLines.test.js`): a new RSI and the built-in one read alike. */
export const OSCILLATOR_LINES = Object.freeze({ rsi: [70, 50, 30], stoch: [80, 20], stochPine: [80, 20], mfi: [80, 20], mfiPine: [80, 20],
  cci: [100, 0, -100], williamsR: [-20, -80] })
const SMOOTHS = new Set(['sma', 'ema', 'rma', 'wma', 'hma', 'alma', 'nz'])
const oscillatorOf = (n) => (!n || typeof n !== 'object' ? null
  : WRAPS.has(n.type) || (n.type === 'call' && SMOOTHS.has(n.name)) ? oscillatorOf((n.args || [])[0])
    : n.type === 'call' && Object.prototype.hasOwnProperty.call(OSCILLATOR_LINES, n.name) ? n.name : null)

/** The lines a new pane is read against, when every line drawn in it is read against the same ones; else null. */
export function readingLines(trees) {
  if (!trees.length) return null
  const own = trees.map((t) => { const k = oscillatorOf(t); return k ? OSCILLATOR_LINES[k] : signIsTheReading(t) ? [0] : null })
  return own[0] && own.every((l) => l && l.join() === own[0].join()) ? [...own[0]] : null
}

/** The whole range of a bounded reading, when every line of a new pane is read on the same one ("is 25 low?" needs the 0 and
 *  the 100 on screen); else null. */
const RANGES = Object.freeze({ rsi: [0, 100], stoch: [0, 100], stochPine: [0, 100], mfi: [0, 100], mfiPine: [0, 100], percentrank: [0, 100],
  williamsR: [-100, 0] })
/** ⭐⭐ (2026-12-21, rig lane_specific-D004 "Williams %R 14 flipped so it reads 0 to 100": `williamsR(...) + 100` was no
 *  bounded reading here, so its pane autoscaled on the wide band and printed a cut-off 120) the range of a bounded reading,
 *  carried through a fixed shift, a fixed scale or a sign flip (`x + 100`, `100 - rsi`, `x * -1`, `-x`, `x / 100`), or null.
 *  A number on both sides, or a series on both sides, is not a reading of one range. */
function rangeOf(n) {
  if (!n || typeof n !== 'object') return null
  if (WRAPS.has(n.type) || (n.type === 'call' && SMOOTHS.has(n.name))) return rangeOf((n.args || [])[0])
  if (n.type === 'call') return Object.prototype.hasOwnProperty.call(RANGES, n.name) ? RANGES[n.name] : null
  if (n.type !== 'op') return null
  const [a, b] = n.args || []
  // a number, or a negative one (`-1` is `u-` of 1 in the canonical tree)
  const k = (x) => (isNum(x) && Number.isFinite(x.value) ? x.value
    : x && x.type === 'op' && x.name === 'u-' && isNum((x.args || [])[0]) && Number.isFinite(x.args[0].value) ? -x.args[0].value : null)
  if (n.name === 'u-' && (n.args || []).length === 1) { const r = rangeOf(a); return r ? [-r[1], -r[0]] : null }
  if (n.name === '+' || n.name === '-') {
    if (k(b) !== null) { const r = rangeOf(a), d = n.name === '+' ? k(b) : -k(b); return r ? [r[0] + d, r[1] + d] : null }
    if (k(a) !== null) { const r = rangeOf(b); return !r ? null : n.name === '+' ? [r[0] + k(a), r[1] + k(a)] : [k(a) - r[1], k(a) - r[0]] }
    return null
  }
  if (n.name === '*' || n.name === '/') {
    const by = n.name === '*' ? (k(b) !== null ? k(b) : k(a)) : (k(b) ? 1 / k(b) : null)
    const r = rangeOf(n.name === '*' && k(b) === null ? b : a)
    return r && by ? (by > 0 ? [r[0] * by, r[1] * by] : [r[1] * by, r[0] * by]) : null
  }
  return null
}
export function wholeRange(trees) {
  const of = trees.map((t) => rangeOf(t))
  // (2026-12-21) `+ 0`: a flip leaves -0 (`0 * -1`), and the stored range says 0
  return of.length && of[0] && of.every((r) => r && r.join() === of[0].join()) ? { min: of[0][0] + 0, max: of[0][1] + 0 } : null
}

/** A background shade is a tint under the candles: at most 9 % ink. Stronger ones turned a chart olive and brown (A2m canary
 *  style_heavy-007), and were the writer's guess, not the member's wish. */
const SHADE_ALPHA = 0x17
/** Words that ask for a strength: the colour stays as it was given. */
const STRENGTH = /\b(opacity|opaque|transparen\w*|translucen\w*|solid|strong\w*|bold|bright\w*|vivid|dark(er)?)\b/i
export const asksForStrength = (words) => STRENGTH.test((Array.isArray(words) ? words : [words]).filter((w) => typeof w === 'string').join(' '))
/** `colour` as a shade: the same hue, faint; a colour with no hue (the neutral state's grey) is no shade at all. */
export function softShade(colour) {
  const m = typeof colour === 'string' && /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(colour)
  if (!m) return colour
  const [r, g, b] = [0, 2, 4].map((k) => parseInt(m[1].slice(k, k + 2), 16))
  if (Math.max(r, g, b) - Math.min(r, g, b) < 24) return `#${m[1]}00`
  const alpha = Math.min(m[2] === undefined ? 255 : parseInt(m[2], 16), SHADE_ALPHA)
  return `#${m[1]}${alpha.toString(16).padStart(2, '0').toUpperCase()}`
}
