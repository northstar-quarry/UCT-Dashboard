// app/src/components/chart/engine/pineTextFormat.js
//
// ─── ⭐⭐ `str.format` — WHAT TRADINGVIEW DRAWS, AND ONLY WHAT IT HAS BEEN SEEN TO ─
//
// Pine's `str.format(formatString, arg0, arg1, …)` is a MessageFormat-style
// template: literal text with `{N}` placeholders, each optionally carrying a
// format element (`{N,number,#.##}`). The TRANSLATOR compiles the literal
// pattern once, here, into literal parts and argument slots; the OBJECT RUNTIME
// formats each numeric argument per bar with `formatMessageNumber`, also here.
// One module owns both halves so the grammar the translator admits and the
// renderings the runtime produces cannot drift apart.
//
// ⭐⭐⭐ ENGINE 135 — THE RULES ARE MEASURED (`hist-check-39`, `hist-check-40`, NYSE:RDDT 1D, 2026-12-22: 130 texts). ⚰️ This module
// read one number pattern, nothing at 1,000 or more, no tie, no `na`, no percent, no quote and no date, because no capture
// showed them; every one of those is now a row of those two. What they show, all of it Java's own:
//   * a number is Java's `DecimalFormat` on the EXACT binary value, a tie to the even digit: `{0}` is `#,##0.###`
//     (1234.5678 -> "1,234.568", 1.0005 -> "1", -0.0004 -> "-0", 0.1 + 0.2 -> "0.3"); `na` is "NaN" with no words around it;
//   * `{0,number}` the same; `integer` `#,##0`, `percent` `#,##0%`, `currency` `$#,##0.00` (the minus before the `$`);
//     any written pattern (`#.#%`, `000`, `$#,##0.00`, ` #.##`) through `compileDecimalPattern`;
//   * an apostrophe quotes: `''` is one, `'{0}'` is the text {0}, a lone one is dropped;
//   * `{0,date}` / `{0,time}` print in UTC by a Java date pattern (`compileDatePattern`): only a run reads those.
// ⛔ STILL REFUSED BY NAME: an unbalanced brace, an index past the arguments, `choice`, the `medium` / `long` / `full` styles,
// a magnitude of 1e21 or more.

/** The words a `{N,number,WORD}` may carry, as the pattern each one is (`hist-check-39`, `hist-check-40`). */
export const MESSAGE_NUMBER_PRESETS = Object.freeze({ integer: '#,##0', percent: '#,##0%', currency: '$#,##0.00' })

/** Java's default `{N}` number pattern (`120.42566666666667 -> "120.426"`, liquidation-levels RDDT). */
export const MESSAGE_DEFAULT_PATTERN = '#,##0.###'

/** From here JavaScript prints an exponent (F8: witnessed for the default only). */
export const TOSTRING_MAGNITUDE_LIMIT = 1e21

/**
 * ⭐⭐⭐ ENGINE 135 — A NUMBER PATTERN, READ AS JAVA'S `DecimalFormat.applyPattern` READS IT, or `null` for one it does not
 * (`hist-check-40` rows 3-31 and 34-44). Words before the digits, digits, words after them, and after a `;` the words a
 * negative number carries. The three rules nobody guesses:
 *   * a pattern with no `0` still has one required digit, the last `#` before the point: `#.#` prints 0 as "0", `.##` as ".0";
 *   * a `0` after the point does not make one before it: `#.0` prints 0.004 as ".0";
 *   * a point with no digits after it is always printed, and any other character ends the digits: `#.` prints "1235.",
 *     `#.1` prints 1234.5678 as "1235.1" (the 1 is a word), `$` alone prints "$1235".
 * ⛔ Not read, each with no row: a quote, `¤`, `‰`, an exponent, digits after the closing words.
 */
const PATTERNS = new Map()
export function compileDecimalPattern(fmt) {
  if (typeof fmt !== 'string' || fmt === '') return null
  if (!PATTERNS.has(fmt)) {
    if (PATTERNS.size > 500) PATTERNS.clear() // a pattern the script builds as it runs
    PATTERNS.set(fmt, compilePattern(fmt))
  }
  return PATTERNS.get(fmt)
}
function compilePattern(fmt) {
  if (/['¤‰]/.test(fmt)) return null
  const halves = fmt.split(';')
  if (halves.length > 2 || halves[0] === '') return null
  const read = (s) => {
    const m = /^([^#0,.]*)([#0,.]*)([^#0,.]*)$/.exec(s)
    if (!m || (/^E0/.test(m[3]))) return null
    const words = m[1] + m[3]
    return (words.match(/%/g) || []).length > 1 ? null : { prefix: m[1], core: m[2], suffix: m[3], percent: words.includes('%') }
  }
  const p = read(halves[0])
  const neg = halves.length === 2 ? read(halves[1]) : null
  if (!p || (halves.length === 2 && !neg)) return null
  const dot = p.core.indexOf('.')
  if (dot !== p.core.lastIndexOf('.')) return null
  const int = dot < 0 ? p.core : p.core.slice(0, dot)
  const frac = dot < 0 ? '' : p.core.slice(dot + 1)
  if (frac.includes(',') || /,$/.test(int)) return null
  const comma = int.lastIndexOf(',')
  const digits = int.replace(/,/g, '')
  const zeros = (s) => (s.match(/0/g) || []).length
  let minInt = zeros(digits)
  let minFrac = zeros(frac)
  if (minInt + minFrac === 0 && dot >= 0 && digits.length + frac.length > 0) {
    if (digits.length) minInt = 1
    else minFrac = 1
  }
  const words = { prefix: p.prefix, suffix: p.suffix }
  return {
    ...words,
    // a second half that spells the same words is no second half
    negative: neg && (neg.prefix !== p.prefix || neg.suffix !== p.suffix) ? { prefix: neg.prefix, suffix: neg.suffix } : { prefix: `-${p.prefix}`, suffix: p.suffix },
    minInt, minFrac, maxFrac: frac.length,
    group: comma < 0 ? 0 : int.length - comma - 1,
    point: dot >= 0 && frac === '',
    percent: p.percent,
    // Java refuses a `0` before a `#` in the whole part and a `#` before a `0` after the point; TradingView was not asked
    ordered: /^#*0*$/.test(digits) && /^0*#*$/.test(frac),
  }
}

/** `n` through a compiled pattern. `round(a, k)` answers `{int, frac}`, `a >= 0` at `k` decimals; `signedZero` keeps the minus
 *  of a negative that rounds to nothing (`str.format` prints "-0", `str.tostring` "0"). */
function decimalText(n, p, round, signedZero) {
  if (!Number.isFinite(n)) return 'NaN'
  const v = p.percent ? n * 100 : n
  if (Math.abs(v) >= TOSTRING_MAGNITUDE_LIMIT) return null
  const d = round(Math.abs(v), p.maxFrac)
  let frac = d.frac.padEnd(p.minFrac, '0')
  while (frac.length > p.minFrac && frac.endsWith('0')) frac = frac.slice(0, -1)
  let int = d.int.replace(/^0+/, '').padStart(p.minInt, '0')
  if (int === '' && frac === '') int = '0'
  // threes are read (S10 T20); a separator by any other count, where one would show, was never asked: withheld by name
  if (p.group > 0 && p.group !== 3 && int.length > p.group) return null
  if (p.group > 0) int = int.replace(new RegExp(`\\B(?=(\\d{${p.group}})+(?!\\d))`, 'g'), ',')
  const negative = (v < 0 || Object.is(v, -0)) && (signedZero || /[1-9]/.test(int + frac))
  const w = negative ? p.negative : p
  return `${w.prefix}${int}${frac || p.point ? '.' : ''}${frac}${w.suffix}`
}

/** ⭐ W3-S1 — is `fmt` a `{N,number,…}` format this module renders? The ONE answer
 *  `compileMessagePattern` hands out and `objectProgram.js::assertTextNode` checks a
 *  document's `{t:'num', form:'message'}` node against, so the two cannot drift. */
export function isMessageNumberFormat(fmt) {
  return typeof fmt === 'string' && (Object.hasOwn(MESSAGE_NUMBER_PRESETS, fmt) || messagePatternOf(fmt) !== null)
}
const messagePatternOf = (fmt) => {
  const p = compileDecimalPattern(fmt)
  return p && p.ordered ? p : null
}

/**
 * Compile a `str.format` pattern.
 *
 * @param {string} pattern  the literal format string
 * @param {number} argCount how many arguments follow it
 * @returns {{ok: true, parts: Array<{lit: string}|{arg: number, fmt?: string}>}
 *          | {ok: false, why: string}}
 *
 * ⭐ `why` IS A NAME, not a sentence, so a diagnostic can count refusals by kind.
 */
export function compileMessagePattern(pattern, argCount, opts) {
  if (typeof pattern !== 'string') return { ok: false, why: 'format:pattern-not-literal' }
  const parts = []
  let lit = ''
  let quoted = false
  let i = 0
  while (i < pattern.length) {
    const ch = pattern[i]
    // `''` is one apostrophe, anywhere; any other one starts or ends text taken as it is written
    if (ch === "'") {
      if (pattern[i + 1] === "'") { lit += "'"; i += 2 } else { quoted = !quoted; i += 1 }
      continue
    }
    if (quoted) { lit += ch; i += 1; continue }
    if (ch === '}') return { ok: false, why: 'format:brace' }
    if (ch !== '{') { lit += ch; i += 1; continue }
    const close = pattern.indexOf('}', i + 1)
    if (close < 0) return { ok: false, why: 'format:brace' }
    const body = pattern.slice(i + 1, close)
    if (body.includes('{')) return { ok: false, why: 'format:brace' }
    const m = /^\s*(\d+)\s*(?:,(.*))?$/.exec(body)
    if (!m) return { ok: false, why: 'format:element' }
    const index = Number(m[1])
    // ⛔ An index past the arguments is printed back literally by MessageFormat
    // ("{5}"). That is a script bug nobody captured; refused, not reproduced.
    if (!Number.isInteger(index) || index >= argCount) return { ok: false, why: 'format:index' }
    const part = { arg: index }
    if (m[2] !== undefined) {
      // ⛔ W3-S1 r2 — Java's MessageFormat trims a type / style keyword with String.trim,
      // which strips only U+0000..U+0020; JS `\s` and `trim()` also strip NBSP and the other
      // Unicode spaces, and would read a " number" / " percent" that Java does not.
      const comma = m[2].indexOf(',')
      const type = javaTrim(comma < 0 ? m[2] : m[2].slice(0, comma))
      const style = comma < 0 ? null : m[2].slice(comma + 1)
      if (type === 'number') {
        // a pattern keeps the spaces it was written with (`{0,number, #.##}` prints " 1234.57"); a keyword does not
        if (style === null) part.fmt = MESSAGE_DEFAULT_PATTERN
        else if (Object.hasOwn(MESSAGE_NUMBER_PRESETS, javaTrim(style))) part.fmt = javaTrim(style)
        else if (messagePatternOf(style) !== null) part.fmt = style
        else return { ok: false, why: `format:number-pattern:${style}` }
      } else if ((type === 'date' || type === 'time') && opts && opts.dates === true) {
        part.date = style === null ? DATE_STYLES[type] : Object.hasOwn(DATE_STYLES, `${type}:${javaTrim(style)}`) ? DATE_STYLES[`${type}:${javaTrim(style)}`] : style
        if (compileDatePattern(part.date) === null) return { ok: false, why: `format:date-pattern:${style}` }
      } else return { ok: false, why: `format:element:${type || 'empty'}` }
    }
    if (lit) { parts.push({ lit }); lit = '' }
    parts.push(part)
    i = close + 1
  }
  if (lit) parts.push({ lit })
  return { ok: true, parts }
}

/** `{0,date}`, `{0,time}` and their four styles as the patterns they are (`hist-check-40` rows 45-47, `hist-check-562`). */
const DATE_STYLES = Object.freeze({
  date: 'MMM d, yyyy', 'date:short': 'M/d/yy', 'date:medium': 'MMM d, yyyy', 'date:long': 'MMMM d, yyyy', 'date:full': 'EEEE, MMMM d, yyyy',
  // (a narrow no-break space before AM / PM, as TradingView prints it; the zone is always UTC)
  time: 'h:mm:ss\u202fa', 'time:short': 'h:mm\u202fa', 'time:medium': 'h:mm:ss\u202fa', 'time:long': 'h:mm:ss\u202fa z',
  'time:full': "h:mm:ss\u202fa 'Coordinated Universal Time'",
})
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const two = (v) => String(v).padStart(2, '0')
/** ⭐⭐ ENGINE 135 — the letters of a Java date pattern, over `{year, month (1-12), day, dow (0 = Sunday), hour, minute, second, zone}`. */
export const DATE_LETTERS = Object.freeze({
  yyyy: (c) => String(c.year).padStart(4, '0'), yy: (c) => two(c.year % 100),
  M: (c) => String(c.month), MM: (c) => two(c.month), MMM: (c) => MONTHS[c.month - 1].slice(0, 3), MMMM: (c) => MONTHS[c.month - 1],
  d: (c) => String(c.day), dd: (c) => two(c.day),
  E: (c) => DAYS[c.dow].slice(0, 3), EE: (c) => DAYS[c.dow].slice(0, 3), EEE: (c) => DAYS[c.dow].slice(0, 3), EEEE: (c) => DAYS[c.dow],
  H: (c) => String(c.hour), HH: (c) => two(c.hour), h: (c) => String(c.hour % 12 || 12), hh: (c) => two(c.hour % 12 || 12),
  m: (c) => String(c.minute), mm: (c) => two(c.minute), s: (c) => String(c.second), ss: (c) => two(c.second),
  a: (c) => (c.hour < 12 ? 'AM' : 'PM'), z: (c) => c.zone, zz: (c) => c.zone, zzz: (c) => c.zone,
  // the year of the WEEK the day is in (Sunday first), as Java's `Y`: Dec 29 2024 is already "2025"
  YYYY: (c) => String(new Date(Date.UTC(c.year, c.month - 1, c.day + 6 - c.dow)).getUTCFullYear()).padStart(4, '0'),
})
/** A Java date pattern as `[{lit}|{f}]`, or `null` when a letter is not one of those. */
export function compileDatePattern(fmt) {
  if (typeof fmt !== 'string' || fmt === '') return null
  const out = []
  for (const m of fmt.matchAll(/'((?:[^']|'')*)'|([A-Za-z])\2*|[^A-Za-z']+|'/g)) {
    if (m[0] === "'") return null
    if (m[1] !== undefined) out.push({ lit: m[0] === "''" ? "'" : m[1].replace(/''/g, "'") })
    else if (m[2] !== undefined) { if (!Object.hasOwn(DATE_LETTERS, m[0])) return null; out.push({ f: m[0] }) } else out.push({ lit: m[0] })
  }
  return out
}
/** `{0,date,…}` of a time in milliseconds: always UTC (`hist-check-40` row 48 prints the zone). `null` where no date holds it. */
export function messageDateText(ms, fmt) {
  // (a missing time prints the first of January 1970: `hist-check-562` k14)
  const at = Number.isNaN(ms) ? 0 : ms
  if (typeof at !== 'number' || !Number.isFinite(at) || Math.abs(at) > 8.64e15) return null
  const t = new Date(at)
  const c = { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate(), dow: t.getUTCDay(),
    hour: t.getUTCHours(), minute: t.getUTCMinutes(), second: t.getUTCSeconds(), zone: 'UTC' }
  const parts = compileDatePattern(fmt)
  return parts === null ? null : parts.map((x) => (x.f ? DATE_LETTERS[x.f](c) : x.lit)).join('')
}

/** Java's `String.trim`: strips U+0000..U+0020 from both ends, and nothing else. */
function javaTrim(s) {
  return s.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '')
}

/** `a >= 0` at `k` decimals by its exact binary value, a tie to the even digit (T25 2.0625 -> "2.062", `hist-check-39`). */
function evenDigits(a, k) {
  const s = a.toFixed(100) // exact: every digit of a double this large or larger than 1e-30
  const dot = s.indexOf('.')
  const int = s.slice(0, dot)
  const keep = s.slice(dot + 1, dot + 1 + k)
  const rest = s.slice(dot + 1 + k)
  const last = Number(k > 0 ? keep[k - 1] : int[int.length - 1])
  const up = rest[0] > '5' || (rest[0] === '5' && (/[1-9]/.test(rest.slice(1)) || last % 2 === 1))
  return up ? plusOneUlp(int, keep) : { int, frac: keep }
}

/**
 * ⭐⭐ ONE `str.format` NUMBER, as TradingView draws it, or `null` (WITHHELD, `messageNumberWhy`).
 *
 * @param {number} n
 * @param {string} [fmt]  a keyword of `MESSAGE_NUMBER_PRESETS` or a written pattern; absent for a bare `{N}`
 */
export function formatMessageNumber(n, fmt) {
  if (typeof n !== 'number') return null
  const p = messagePatternOf(fmt === undefined ? MESSAGE_DEFAULT_PATTERN : Object.hasOwn(MESSAGE_NUMBER_PRESETS, fmt) ? MESSAGE_NUMBER_PRESETS[fmt] : fmt)
  return p === null ? null : decimalText(n, p, evenDigits, true)
}

/** ⭐ N01 — WHY `formatMessageNumber(n, fmt)` withholds `n`, BY NAME, or `null` when it prints. */
export function messageNumberWhy(n, fmt) {
  if (formatMessageNumber(n, fmt) !== null) return null
  if (typeof n !== 'number') return 'format:not-a-number'
  return fmt !== undefined && !isMessageNumberFormat(fmt) ? 'format:message-pattern-unread' : 'format:magnitude-uncaptured'
}

// ─── ⭐⭐ F3 (2026-10-02) — `str.tostring(n, format)`: ONE GRAMMAR, ONE RENDERING ─
//
// The object lane (host program, and the runtime pane's values drawn through
// it) prints a number into a label, box or cell through `str.tostring`. Its
// format rules live HERE, beside `str.format`'s, for the same reason: the
// translator decides what it admits from the grammar below and the runtime
// renders with the functions below, so the two cannot drift.
//
//   no format          ten decimals, trailing zeros trimmed (C43,
//                      `objectRuntime.js::defaultNumberText`), through the one core
//                      (`tostringNumberText`, CBC-FMT, below)
//   `#`/`0` pattern    `formatPlainNumber` — the C13 integer padding over the one core
//   `format.mintick`   `tickNumberText` — rounds to the symbol's tick and prints
//                      that tick's decimals, trailing zeros KEPT. MEASURED:
//                      trend-targets-algoalpha RDDT (tick 0.01)
//                      `" ✔ TP3 ▸ 222.80"`, `"✘ SL ▸ 109.61"`;
//                      trend-lines-supports-and-resistances RDDT
//                      `"Resistance : 263.50"`. ⚰️ Read as "no format" it
//                      printed `177.5276604489` beside TradingView's `177.53`.
//   literal text       `formatPatternedNumber` — Java DecimalFormat's prefix /
//   around a pattern   suffix: `"Swing H  (#,###.####)"` draws
//                      `"Swing H  (282.95)"` (swing-highlow-zigzag-chartprime
//                      RDDT 282.95 / 119.27, SPY 697.84 / 629.28).
//
//   `format.percent`   two decimals and a `%`, the number itself not multiplied (`hist-check-40`: 33.333 -> "33.33%",
//                      `na` -> "NaN%"); `format.volume` `volumeNumberText`
// ⭐⭐⭐ ENGINE 135 — every other pattern is `compileDecimalPattern`'s (above), rounded as this door rounds: the shortest decimal,
// a tie away from zero, no minus on a zero.

/** What a `str.tostring` format string means, or `null` when this grammar does not cover it (the caller refuses by name). */
export const tostringPatternOf = (fmt) => {
  if (fmt === 'percent' || fmt === 'volume') return { word: fmt }
  const p = compileDecimalPattern(fmt)
  // (`0#` and `#.#0` stay read as they were)
  return p && (p.ordered || isPlainNumberPattern(fmt)) ? p : null
}

/** Is this a pattern `formatPlainNumber` reads WHOLE (no affix, no grouping)? */
export const isPlainNumberPattern = (fmt) => typeof fmt === 'string' && fmt !== ''
  && /^[#0]*(\.[#0]*)?$/.test(fmt)

// ─── ⭐⭐ CBC-FMT — THE ONE `str.tostring` NUMBER CORE ─────────────────────────────
//
// `tostringNumberText(n, {min, max})`: `n` with at most `max` and at least `min` decimals,
// the way TradingView prints it, or `null` (WITHHELD, by the name `tostringNumberWhy`
// gives) where no capture settles the characters. Every `str.tostring` number written with
// no format (`defaultNumberText`, {0, 10}), a `#`/`0` pattern (`formatPlainNumber`) or a
// pattern with words around it (`formatPatternedNumber`) goes through it. ⛔ Two other
// formatters are NOT this one, each by its own capture: `format.mintick` rounds `n / tick` in
// BINARY (`tickNumberText`, below), and `str.format`'s `{N}` is Java's `#,##0.###` on the
// exact binary value (952.4295 prints "952.429" there and "952.43" through `#.###` here) and
// keeps its own (`formatMessageNumber`, F7), a written pattern there included (`hist-check-39`:
// `{0,number,#.##}` of 0.125 is "0.12", `str.tostring(0.125, "#.##")` "0.13").
//
// THE RULES, each read off a capture (W = witnessed; inv-fmt-1115 and capture session S10's
// `vw-fmt-tie-readings-rddt-1d-2026-11-15`, rows T01-T30):
//   F1 no format: up to 10 decimals, trailing zeros trimmed, no grouping, not the symbol's
//      precision (W: w3-format, 300 rows; 88 graded tokens; S10 `vw-cs2-label-number-format`
//      "32.8166666667", "0.8175176096", "1").
//   F2 `na` prints "NaN" under any format (W).
//   F3 an int prints its digits; an integral float prints "2", not "2.0" (W; T28 "5/5").
//   F4 a `#`/`0` pattern keeps as many decimals as it has digits after the point, with NO
//      ten-decimal cap (W at 16: the LRC builtin's `str.tostring(pearsonR,
//      "#.################")` prints 0.8175176096085278; T16, T17; and at 20, T15 0.1 -> "0.1");
//      `#` is optional, `0` required. ⚰️ `formatPlainNumber` capped at 10.
//   F5 an EXACT binary tie rounds half AWAY from zero: 1.5 -> 2, 2.5 -> 3, -1.5 -> -2,
//      -0.5 -> -1 (W: vw-int-array-avg R06/R09/R10/R14/R17/R19, -neg A11-A13).
//   F6 a DECIMAL tie rounds UP, read on the SHORTEST decimal of the double ("decup"): 1.005 ->
//      "1.01", 163.265 -> "163.27", 145.795 -> "145.8", 1.255 -> "1.26", -1.005 -> "-1.01"
//      (W: T01-T04, T07, where rounding |x| · 10^k in binary would print 1, 163.26, 145.79,
//      1.25, -1), 127.705 -> "127.71", 2.675 -> "2.68" (T05, T06), at the tenth decimal with no
//      format (T19 1.00000000005 -> "1.0000000001"), and through a carry (T30 99999.995 ->
//      "100000"). ⚰️ `n.toFixed(k)` rounds the double 127.70499999… DOWN (127.7).
//   F7 a value that rounds to zero prints WITHOUT a sign: -0.004 "#.##" -> "0" (T13),
//      -1e-12 -> "0" (T14), -0.4 "#" -> "0" (T26), 1e-11 -> "0" (T29).
//   F8 no format at 1e21 or more prints JavaScript's exponent form: 1e21 -> "1e+21" (T18).
//   F9 "," groups the integer part by three: 1234.5 through "#,###.##" -> "1,234.5" (T20).
// ⛔ STILL WITHHELD BY NAME: a PATTERN at 1e21 or more (`format:magnitude-uncaptured`: only the
//   default's exponent is witnessed), a grouping of any size but three
//   (`format:grouping-uncaptured`), a negative value under a literal prefix
//   (`format:negative-under-prefix`).

/** `str.tostring(n)` with no format: up to ten decimals (F1), the exponent form from 1e21 (F8). */
export const TOSTRING_DEFAULT_BOUNDS = Object.freeze({ min: 0, max: 10, exponent: true })
/** The shortest round-trip decimal of `a >= 0` as `{int, frac}` digit strings, never in
 *  exponent form (`a` below `TOSTRING_MAGNITUDE_LIMIT`). */
function plainDigits(a) {
  let s = String(a)
  const m = /^(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s)
  if (m) {
    const digits = m[1] + (m[2] || '')
    const e = Number(m[3])
    if (e < 0) s = `0.${'0'.repeat(-e - 1)}${digits}`
    else s = digits.length > e + 1 ? `${digits.slice(0, e + 1)}.${digits.slice(e + 1)}` : digits + '0'.repeat(e + 1 - digits.length)
  }
  const [int, frac = ''] = s.split('.')
  return { int, frac }
}

/** `{int, frac}` plus one unit in the last place of `frac`, in decimal. */
function plusOneUlp(int, frac) {
  const all = (int + frac).split('').map(Number)
  let i = all.length - 1
  while (i >= 0) {
    if (all[i] === 9) { all[i] = 0; i -= 1 } else { all[i] += 1; break }
  }
  let s = all.join('')
  if (i < 0) s = `1${s}`
  const cut = s.length - frac.length
  return { int: s.slice(0, cut), frac: s.slice(cut) }
}

/** F5 / F6 ("decup"): the shortest decimal of `a`, rounded half-up at `k` decimals. */
function decupDigits(a, k) {
  const { int, frac } = plainDigits(a)
  if (frac.length <= k) return { int, frac }
  const keep = frac.slice(0, k)
  return Number(frac[k]) >= 5 ? plusOneUlp(int, keep) : { int, frac: keep }
}

/** The body text of `{int, frac}` under `min`/`max` decimals: padded with required zeros,
 *  optional trailing zeros trimmed, a bare point dropped. */
function renderDigits(d, min, max) {
  let f = d.frac.padEnd(min, '0')
  if (f.length > max) f = f.slice(0, max)
  while (f.length > min && f.endsWith('0')) f = f.slice(0, -1)
  return f ? `${d.int}.${f}` : d.int
}

const boundsOf = (b) => {
  const max = b && Number.isInteger(b.max) && b.max >= 0 ? b.max : TOSTRING_DEFAULT_BOUNDS.max
  const min = b && Number.isInteger(b.min) && b.min >= 0 ? Math.min(b.min, max) : 0
  return { min, max, exponent: !!(b && b.exponent === true) }
}

/**
 * ⭐⭐ CBC-FMT — WHY `tostringNumberText(n, bounds)` withholds `n`, BY NAME, or `null` when
 * every rule above settles the characters (`na` included: it prints "NaN"). The ONE
 * authority: `tostringNumberText` asks it.
 * @returns {null|'format:not-a-number'|'format:magnitude-uncaptured'}
 */
export function tostringNumberWhy(n, bounds) {
  if (typeof n !== 'number') return 'format:not-a-number'
  if (!Number.isFinite(n)) return null
  if (Math.abs(n) >= TOSTRING_MAGNITUDE_LIMIT && !boundsOf(bounds).exponent) return 'format:magnitude-uncaptured'
  return null
}

/**
 * ⭐⭐ CBC-FMT — ONE `str.tostring` NUMBER, as TradingView prints it with `min`..`max`
 * decimals, or `null` (WITHHELD: `tostringNumberWhy` names why). `na` prints "NaN".
 * @param {number} n
 * @param {{min?: number, max?: number, exponent?: boolean}} [bounds]  default: no format
 * @returns {string|null}
 */
export function tostringNumberText(n, bounds = TOSTRING_DEFAULT_BOUNDS) {
  if (typeof n !== 'number') return null
  if (!Number.isFinite(n)) return 'NaN'
  if (tostringNumberWhy(n, bounds) !== null) return null
  if (Math.abs(n) >= TOSTRING_MAGNITUDE_LIMIT) return String(n) // F8
  const { min, max } = boundsOf(bounds)
  const body = renderDigits(decupDigits(Math.abs(n), max), min, max)
  // F7: a value that rounds to zero carries no sign
  return n < 0 && !/^0+(\.0*)?$/.test(body) ? `-${body}` : body
}

/** Why `formatPlainNumber(n, fmt)` withholds `n` (a name), or `null`. */
export function plainNumberWhy(n, fmt) {
  return isPlainNumberPattern(fmt) ? patternedNumberWhy(n, fmt) : 'format:pattern-unread'
}

/** `#`/`0` patterns: required decimals are the `0`s, optional the `#`s (F4, no cap); a leading `00` pads the whole part (C13). */
export function formatPlainNumber(n, fmt) {
  return isPlainNumberPattern(fmt) ? formatPatternedNumber(n, fmt) : null
}

/** Why `formatPatternedNumber(n, fmt)` withholds `n` (a name), or `null`. */
export function patternedNumberWhy(n, fmt) {
  if (typeof n !== 'number') return 'format:not-a-number'
  if (formatPatternedNumber(n, fmt) !== null) return null
  if (fmt === 'volume') return 'format:volume-uncaptured'
  return tostringPatternOf(fmt) ? 'format:magnitude-uncaptured' : 'format:pattern-unread'
}

/** ⭐⭐ `str.tostring(n, fmt)` — or `null` (WITHHELD, `patternedNumberWhy`). */
const PERCENT_TEXT = compileDecimalPattern('0.00')
export function formatPatternedNumber(n, fmt) {
  if (typeof n !== 'number') return null
  if (fmt === 'volume') return volumeNumberText(n)
  if (fmt === 'percent') { // (`na` is "NaN%")
    const s = decimalText(n, PERCENT_TEXT, decupDigits, false)
    return s === null ? null : `${s}%`
  }
  const p = tostringPatternOf(fmt)
  return p === null ? null : decimalText(n, p, decupDigits, false)
}

/**
 * ⭐⭐ `str.tostring(n, format.mintick)` given the symbol's tick as its decimal
 * text (`"0.01"`, `"0.25"`) — rounded to a multiple of the tick and printed with
 * the tick's decimals, trailing zeros kept. `null` (WITHHELD) with no settled tick.
 * `na` prints `NaN`, as every other `str.tostring` does.
 * ⭐⭐ CBC-FMT (S10, `vw-fmt-tie-readings` T08-T12) — THE TICK IS ROUNDED IN BINARY, `n / tick`,
 * NOT the pattern's decimal reading: 1.005 -> "1.00" and 163.265 -> "163.26" (T08, T09:
 * 1.005 / 0.01 = 100.49999…, where "#.##" prints 1.01), an exact tie rounds up (T10 0.125 ->
 * "0.13"), a value that rounds to zero prints unsigned (T11 -0.004 -> "0.00"), and no
 * grouping at 1000 or more (T12 1234.5 -> "1234.50"). 127.705 / 0.01 is 12770.5 exactly:
 * "127.71" (support-resistance-mtf-flux RDDT). ⛔ Still withheld: a NEGATIVE exact tie (which
 * way it goes is not captured) and any tie at a tick that is not a power of ten (`0.25`).
 */
export function tickNumberText(n, tickText) {
  if (typeof tickText !== 'string' || !/^\d+(\.\d+)?$/.test(tickText)) return null
  const tick = Number(tickText)
  if (!(tick > 0)) return null
  if (typeof n !== 'number') return null
  if (!Number.isFinite(n)) return 'NaN'
  const dot = tickText.indexOf('.')
  const decimals = dot < 0 ? 0 : tickText.length - dot - 1
  const q = n / tick
  const powerOfTen = /^(1|0\.0*1)$/.test(tickText)
  if (powerOfTen) {
    if (q - Math.floor(q) === 0.5 && q < 0) return null
  } else if (Math.abs(Math.abs(q - Math.trunc(q)) - 0.5) < 1e-9) {
    return null
  }
  // (a value that rounds to zero: `Math.round` answers -0, and `(-0).toFixed` prints "0.00",
  // the unsigned zero T11 shows — no guard is needed for it)
  const k = Math.round(q)
  return (k * tick).toFixed(Math.min(decimals, 20))
}

/** ⭐ TC — WHY `tickNumberText` withheld (`null` when it prints): no tick this binding settles
 *  (`format:tick-unsettled`: the symbol's exchange has no witnessed tick), or a tie no capture
 *  shows (`format:tick-tie-uncaptured`: a NEGATIVE exact tie, any tie at a tick that is not a
 *  power of ten). Read by the runtime lane, which stops a run BY THIS NAME rather than print. */
export function tickNumberWhy(n, tickText) {
  if (tickNumberText(n, tickText) !== null) return null
  if (typeof tickText !== 'string' || !/^\d+(\.\d+)?$/.test(tickText) || !(Number(tickText) > 0)) return 'format:tick-unsettled'
  if (typeof n !== 'number') return 'format:not-a-number'
  return 'format:tick-tie-uncaptured'
}

/**
 * ⭐⭐ H5 (step 84) — `str.tostring(n, format.volume)`, ONLY where captures pin it,
 * else `null` (WITHHELD). `na` prints `NaN`, as every other `str.tostring` does.
 *
 * WITNESSED (multicator-table, 2026-10-02, each against OUR computation of the same
 * value on the capture's own bars): RDDT volume 3,125,951 → `"3.126M"`, SPY volume
 * 46,335,295 → `"46.335M"`, RDDT OBV from the listing −29,983,517 → `"-29.984M"`;
 * and SPY's OBV `"10.801B"` (its value is not reproducible off the listing, so it
 * pins only the `B` suffix and the three decimals). So: a magnitude in millions or
 * billions, divided by 10^6 / 10^9, rounded to three decimals, a minus sign before
 * it, the suffix after.
 * ⭐⭐ ENGINE 135 (`hist-check-40` rows 54-55) — and `K` from one thousand, zeros at the end dropped (1000 -> "1K", 12345 ->
 * "12.345K", 15500000 -> "15.5M"), below one thousand a whole number with no letter (999, 0.5 -> "1").
 * ⛔ WITHHELD: a tie at the third decimal, 1,000 billion or more, a value that rounds up to the next unit (`999.9996M`).
 */
export const VOLUME_UNITS = Object.freeze([[1e9, 'B'], [1e6, 'M'], [1e3, 'K']])
export function volumeNumberText(n) {
  if (typeof n !== 'number') return null
  if (!Number.isFinite(n)) return 'NaN'
  const a = Math.abs(n)
  const unit = VOLUME_UNITS.find(([u]) => a >= u)
  if (a >= 1e12) return null
  if (!unit) {
    const whole = Math.floor(a + 0.5)
    if (whole >= 1000 || (n < 0 && a % 1 === 0.5)) return null
    return `${n < 0 && whole > 0 ? '-' : ''}${whole}`
  }
  const q = (a / unit[0]) * 1000
  if (Math.abs(q - Math.floor(q) - 0.5) < 1e-9) return null
  const k = Math.round(q)
  return k >= 1e6 ? null : `${n < 0 ? '-' : ''}${k / 1000}${unit[1]}`
}

/**
 * ⭐⭐ CBC-FMT (S17 follow-up) — `str.tostring(<a numeric constant>)` with NO format. `null` when this
 * function has nothing to say (the argument is not a constant, or both readings print the same
 * characters): the caller prints the one core's ten-decimal text (`tostringNumberText`, {0, 10}).
 * Otherwise `{ text }` (print exactly this) or `{ why }` (withhold by that name).
 *
 * The two readings: FULL, the literal's shortest decimal (its source text), and TEN, the ten-decimal
 * default every computed value takes (`close / 3` -> "32.8166666667"). ⭐ THE VERSION DECIDES — all four
 * cells of {v5, v6} x {the call directly a label's text, the call through a concatenating helper} are
 * witnessed (NYSE:RDDT 1D):
 *   - //@version=5: a numeric LITERAL prints IN FULL, direct (S17 `vw-cs2-label-format`:
 *     "0.8175176096085278", "0.000012345678901234") or through a helper (s21
 *     `vw-cs2-label-format-v5-helper`);
 *   - //@version=6: every number prints at ten decimals, direct (s21 `vw-cs2-label-format-v6-direct`) or
 *     through a helper (S10 `vw-cs2-label-number-format` F03 "0.8175176096"; `vw-fmt-tie-readings` T14 a
 *     negated literal, T19 / T29; F05 `1.0 / 3.0`).
 * Computed values print at ten decimals in both. WITHHELD by name where the readings part
 * (`format:literal-uncaptured`): v4 and earlier (and no pragma); at v5 a negated literal or a constant
 * expression (neither is captured there), a literal whose source text is not its shortest decimal
 * (`1.50`, `.5`), and a full text in exponent form.
 * @param {object} node  the parsed argument (`{type: 'number', value, tok}`, `{type: 'unary', op: '-'}`, …)
 * @param {{version: number|null}} at
 * @returns {null|{text: string}|{why: string}}
 */
export const LITERAL_TOSTRING_UNCAPTURED = 'format:literal-uncaptured'
const CONST_BINARY = new Set(['+', '-', '*', '/'])
function constNumberOf(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 16) return null
  if (node.type === 'number') {
    if (node.tok && node.tok.kind === 'ident') return null // `true` / `false` parse to a number node
    const v = Number(node.value)
    return Number.isFinite(v) ? { v, kind: 'literal' } : null
  }
  if (node.type === 'unary' && node.op === '-') {
    const a = constNumberOf(node.arg, depth + 1)
    return a ? { v: -a.v, kind: a.kind === 'literal' ? 'negated' : 'expr' } : null
  }
  if (node.type === 'binary' && CONST_BINARY.has(node.op)) {
    const a = constNumberOf(node.left, depth + 1)
    const b = constNumberOf(node.right, depth + 1)
    if (!a || !b) return null
    const v = node.op === '+' ? a.v + b.v : node.op === '-' ? a.v - b.v : node.op === '*' ? a.v * b.v : a.v / b.v
    return Number.isFinite(v) ? { v, kind: 'expr' } : null
  }
  return null
}
export function literalTostringText(node, at) {
  const c = constNumberOf(node)
  if (!c) return null
  const ten = tostringNumberText(c.v, TOSTRING_DEFAULT_BOUNDS)
  if (ten === null) return null // the one core withholds it already, by its own name
  const full = String(c.v)
  if (full === ten) return null
  const version = at && Number.isFinite(at.version) ? at.version : null
  if (version !== null && version >= 6) return null // TEN, witnessed (S10, s21)
  // the literal's SOURCE text (`tok.raw`) must be the shortest decimal too: `1.50`, `.5`, `5e-1` are not witnessed
  const raw = node.tok && node.tok.raw !== undefined ? String(node.tok.raw) : String(node.value)
  if (version === 5 && c.kind === 'literal' && raw === full && !/e/i.test(full)) {
    return { text: full } // FULL, witnessed (S17, s21)
  }
  return { why: LITERAL_TOSTRING_UNCAPTURED }
}
export const LITERAL_TOSTRING_SENTENCE = '`str.tostring` of a numeric constant with no format: TradingView prints a '
  + 'numeric literal IN FULL at //@version=5 and every number to TEN decimals at //@version=6 (captures '
  + '`vw-cs2-label-format`, `vw-cs2-label-number-format` and their s21 re-takes), and no capture shows what this '
  + 'script\'s version (or this constant\'s spelling) prints, so the text is withheld rather than printed one way '
  + 'when TradingView may print the other'
