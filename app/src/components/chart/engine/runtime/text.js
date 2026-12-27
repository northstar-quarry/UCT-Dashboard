// app/src/components/chart/engine/runtime/text.js
//
// ─── THE `str.*` TABLE THE RUNTIME EXECUTES ─────────────────────────────────
//
// ⛔⛔ WHY THIS IS NOT IN `interpret.js` WITH THE POINTWISE TABLE. `OP.POINTWISE`
// deliberately borrows the columnar lane's own scalar implementations, so a
// builtin over runtime state and the same builtin over a pure series are the
// same arithmetic BY CONSTRUCTION. That argument does not reach here, because
// the columnar lane has no text implementations to borrow and must not grow
// any: `pine.js::PINE_TEXT_PREDICATE` admits exactly four `str.*` names on the
// stated ground that each CONSUMES text and answers with a NUMBER, so nothing
// textual survives the fold — and says in the same breath that a text PRODUCER
// "is the step that would make text a value". These are producers. They belong
// where a slot can hold a value, which is here.
//
// ⭐ THE FOUR CONSUMERS APPEAR IN BOTH LANES, AND THAT IS INTENTIONAL, NOT A
// SECOND AUTHORITY. The columnar lane folds `str.contains(syminfo.ticker, "/")`
// at BIND time, when both operands are fixed for the binding; this lane answers
// the same question about a value that changes bar to bar, which that fold
// cannot see. Different inputs, same answer — and `strBuiltins.test.js` pins
// the agreement on the shapes both can reach.
//
// ⛔ EVERY ENTRY DECLARES ITS OPERAND KINDS, and the VM checks them from THAT
// declaration rather than each function checking its own. One check site cannot
// drift; seven hand-written checks can, and the one that drifts is the one
// nobody reads again.

import { formatNumber, formatNumberWhy } from '../objectRuntime.js'
import { tickNumberText, tickNumberWhy, volumeNumberText, formatMessageNumber, messageNumberWhy, isPlainNumberPattern, messageDateText, compileMessagePattern } from '../pineTextFormat.js'
import { timestampMs, canonicalZone, instantField, INSTANT_FIELDS, sessionOf, sessionInstant, sessionInstantFrom, periodInstantFrom, barAhead, PICKED_TFS, pickedTfAt, sessionMinutesAt, periodCodeOf } from './clockFns.js'
// ⭐ ONE AUTHORITY for "a Pine runtime error, the script stops here": `collections.js`'s
// `PineRuntimeError` (name 'runtime.error', guard 'runtime:runtime.error'). The pane
// pipeline (`runtimeColumns.js`) tells a reached runtime error from an engine failure by
// exactly that name; a second class here would be retried WITHOUT drawings and draw the
// plots where TradingView stops the script.
import { PineRuntimeError } from './collections.js'
import { timeText } from './dateText.js'
import { isMatrix } from './matrices.js'
import { byteTransparency } from './colours.js'
import { unpackColor } from '../colorInt.js'
import { themeColourOfPacked } from '../objectTheme.js'

/** An enum value is a key ending in its title (`pineRuntimeFrontend.js::enumValueKey`): text prints the title. */
const enumTitleOf = (v) => (v.startsWith('\u0001enum:') ? v.slice(v.lastIndexOf('\u0001') + 1) : v)

// ⭐⭐ W4-T11 INDEX RULES, ONE PLACE. Pine's `str.substring` is 0-BASED with an
// EXCLUSIVE end (`begin_pos` is the first character kept, `end_pos - 1` the last).
// ⛔ A position outside `0 <= begin <= end <= length`, or one that is not a whole
// number, is a Pine RUNTIME ERROR rather than a silent clamp: clamping would draw
// a value where TradingView stops the script. ⚠️ NEEDS CAPTURE (queue row W4-T11-a):
// whether the error is raised or `na` returned for each bad position.
function substringOf(s, begin, end) {
  if (!Number.isInteger(begin) || !Number.isInteger(end)) {
    throw new PineRuntimeError(`\`str.substring\` takes whole-number positions, got ${begin} and ${end}`)
  }
  if (begin < 0 || end < begin || end > s.length) {
    throw new PineRuntimeError(
      `\`str.substring\` positions ${begin}..${end} are outside a text of length ${s.length}; Pine stops the script here`)
  }
  return s.slice(begin, end)
}

/** ⭐⭐ ENGINE 135 — `timeframe.from_seconds(s)`, read on TradingView for 84 numbers of seconds (`hist-check-24`,
 *  `hist-check-30`, `hist-check-32`, NYSE:RDDT 1D). Up to 30 seconds: the next of 1, 5, 10, 15, 30 (zero and below: `1S`).
 *  Up to a day: whole minutes, rounded up (3601 is `61`). From a day: `12M` from 365 days on; else weeks when the
 *  number is an exact count of weeks (604800 is `1W`, 604799 is `7D`); else months when it is an exact count of
 *  2,628,003 seconds; else days, rounded up. ⛔ `na` answers some two-letter text TradingView was not asked to spell. */
const SECOND_FRAMES = [1, 5, 10, 15, 30]
const DAY_SECONDS = 86400
const WEEK_SECONDS = 604800
const MONTH_SECONDS = 2628003
export function timeframeText(s) {
  if (!Number.isFinite(s)) {
    throw new PineRuntimeError('`timeframe.from_seconds` of `na`: the text TradingView answers there has not been read')
  }
  if (s <= 30) return `${SECOND_FRAMES.find((n) => s <= n)}S`
  if (s < DAY_SECONDS) return String(Math.ceil(s / 60))
  if (s >= 365 * DAY_SECONDS) return '12M'
  if (s % WEEK_SECONDS === 0) return `${s / WEEK_SECONDS}W`
  if (s % MONTH_SECONDS === 0) return `${s / MONTH_SECONDS}M`
  return `${Math.ceil(s / DAY_SECONDS)}D`
}
/** ⭐⭐ ENGINE 135 — the seconds in one bar of the timeframe `text` names (`hist-check-24`: 31 spellings; a month is
 *  2,628,003). `""` is the chart's own. ⛔ A text that names no timeframe stops the run, as TradingView does. */
const FRAME_UNIT = { S: 1, '': 60, D: DAY_SECONDS, W: WEEK_SECONDS, M: MONTH_SECONDS }
const FRAME_MOST = { S: 45, '': 1440, D: 365, W: 52, M: 12 }
export function timeframeTextSeconds(text, own) {
  if (text === '') return own
  const m = /^(\d*)([SDWM]?)$/.exec(text)
  const n = m ? (m[1] === '' ? 1 : Number(m[1])) : 0
  if (!m || n < 1 || n > FRAME_MOST[m[2]]) {
    throw new PineRuntimeError(`\`timeframe.in_seconds\`: "${text}" names no timeframe`)
  }
  return n * FRAME_UNIT[m[2]]
}

// ⭐ `str.replace` replaces the Nth occurrence (0-BASED, left to right) of a
// LITERAL target, occurrences NON-OVERLAPPING; a missing Nth occurrence leaves the
// source unchanged. ⛔ An empty target has no defined occurrence: refused at run
// time by name rather than answered with JavaScript's insert-at-0.
function replaceNth(s, target, replacement, n) {
  if (!Number.isInteger(n) || n < 0) {
    throw new PineRuntimeError(`\`str.replace\` takes a whole-number occurrence from 0, got ${n}`)
  }
  if (target === '') throw new PineRuntimeError('`str.replace` cannot find an empty target')
  let at = -1
  let from = 0
  for (let k = 0; k <= n; k += 1) {
    at = s.indexOf(target, from)
    if (at < 0) return s
    from = at + target.length
  }
  return s.slice(0, at) + replacement + s.slice(at + target.length)
}

// ⭐⭐ STR-TONUMBER (engine 90) — `str.tonumber`, AS TRADINGVIEW READS TEXT. A plain decimal (an optional
// sign, digits, an optional point and fraction: "12", "-2", "+2", "1.5", ".5", "5.", "007") is its value once
// the SPACES around it are dropped (" 3" and "3 " are 3); anything else is `na` (NaN here). WITNESSED on every
// one of the 21 rows of `vw-bi-str-tonumber-spy-1d-2026-11-19`, every bar: "1,000", "0x10", "NaN", "inf", "",
// "abc", "12abc", "1_000" and the EXPONENT spellings "1e3" / "1E-2" are all `na`. ⚰️ This lane read "1e3" as
// 1000 and "1E-2" as 0.01, and " 3" / "3 " as `na` (four rows DIVERGE on every bar, served wrong).
// ⛔ Never `Number(s)`: it answers `0` for "", accepts "0x10", "Infinity", exponents and every blank.
// ⛔ ONLY THE SPACE IS MEASURED: text that begins or ends with a tab, a line break or another blank stops the
// run by name (`SURROUNDING_OTHER_BLANK`) rather than being read either way. Capture row Q-STN2.
const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)$/
const SURROUNDING_SPACES = /^ +| +$/g
const SURROUNDING_OTHER_BLANK = /^\s|\s$/
const toNumber = (s) => {
  const t = s.replace(SURROUNDING_SPACES, '')
  if (SURROUNDING_OTHER_BLANK.test(t)) {
    throw new PineRuntimeError('`str.tonumber` of text that begins or ends with a tab, a line break or another '
      + 'blank that is not a space: how TradingView reads that text is not measured, so no number is given for it')
  }
  return DECIMAL.test(t) ? Number(t) : NaN
}

// ⭐⭐ ENGINE 135 — `str.repeat(s, n, separator)` and `str.match(s, regex)`: the first match, "" when there is none
// (`hist-check-40` rows 32-33). A pattern is Java's; what JavaScript reads another way (possessive counts, atomic groups,
// flags inside, `\\p{…}`, class arithmetic) stops the run by name.
const REPEAT_MOST = 4096
function repeatText(s, n, sep) {
  if (!Number.isInteger(n) || n < 0) throw new PineRuntimeError(`\`str.repeat\` takes a whole number of copies from 0, got ${n}`)
  if (n * (s.length + sep.length) > REPEAT_MOST * 4) throw new PineRuntimeError('`str.repeat` makes a text longer than TradingView holds')
  return n === 0 ? '' : s + (sep + s).repeat(n - 1)
}
function matchText(s, regex) {
  const flag = /^\(\?([is]+)\)/.exec(regex)
  const body = flag ? regex.slice(flag[0].length) : regex
  if (/[*+?}]\+|\(\?>|\(\?[a-z-]+[):]|\\[pPQEAzZGhHvVRX]|&&|\[[^\]]*\[/.test(body)) {
    throw new PineRuntimeError(`\`str.match\`: the pattern "${regex}" uses a form this engine does not read as TradingView does`)
  }
  let re
  try { re = new RegExp(body, flag ? [...new Set(flag[1])].join('') : '') } catch { throw new PineRuntimeError(`\`str.match\`: "${regex}" is not a pattern`) }
  const m = re.exec(s)
  return m ? m[0] : ''
}

// ⭐ `str.pos`: 0-based index of the FIRST occurrence, `na` when absent.
const posOf = (s, sub) => { const i = s.indexOf(sub); return i < 0 ? NaN : i }

/** `str.format_time` (`dateText.js`): a pattern or a zone TradingView or this engine does not read stops the run by name. */
function formatTime(ms, fmt, zone) {
  const r = timeText(ms, fmt, zone)
  if (r.text === undefined) throw new PineRuntimeError(`\`str.format_time\`: ${r.why}`)
  return r.text
}

/**
 * @typedef {object} TextFn
 * @property {string[]} args     operand kinds, in order ('string' today)
 * @property {'string'|'number'} returns
 * @property {Function} fn       applied only after the kinds are checked
 */

/** @type {Readonly<Record<string, TextFn>>} */
export const TEXT_FNS = Object.freeze({
  // ⛔⛔ `replaceAll`, NEVER `replace`. With a STRING needle, `replace` replaces
  // only the FIRST occurrence — so a member's `str.replace_all(list, "\n", ",")`
  // over a pasted watchlist would join the first two lines and silently drop
  // every symbol after them. Pine replaces every occurrence.
  //
  // ⛔ AND THE NEEDLE IS LITERAL, WHICH IS THE SECOND REASON A REGEX PATH IS
  // WRONG. `str.replace_all("BRK.B", ".", "-")` must give `BRK-B`; a regex `.`
  // matches any character and would give `---B`. Real tickers carry dots.
  // `String.prototype.replaceAll` with a string needle is literal by contract.
  'str.replace_all': {
    args: ['string', 'string', 'string'],
    returns: 'string',
    fn: (s, target, replacement) => s.replaceAll(target, replacement),
  },
  // ⚠️ Pine's `str.trim` removes leading and trailing whitespace. It does NOT
  // collapse the inside, which is why the test pins a fixture with an interior
  // space — a `.replace(/\s+/g, '')` would pass a naive fixture and mangle
  // every multi-word string a member has.
  'str.trim': { args: ['string'], returns: 'string', fn: (s) => s.trim() },
  // ⭐⭐ ENGINE 135 — A MISSING TEXT IS THE EMPTY TEXT (`hist-check-48` v5, `-49` v6: `na("")` is true, `s == ""` is true of an
  // `na` `s`, its length is 0, it prints nothing). The run holds an unset text slot as a number's `na`; this is that value read.
  'text/held': { args: ['any'], returns: 'string', fn: (v) => (typeof v === 'string' ? v : '') },
  'str.upper': { args: ['string'], returns: 'string', fn: (s) => s.toUpperCase() },
  'str.lower': { args: ['string'], returns: 'string', fn: (s) => s.toLowerCase() },

  // ── the consumers: text in, NUMBER out ──
  // ⭐ A Pine `bool` is 1/0 in this engine's value model, the same spelling the
  // columnar lane uses, so these compose with every existing numeric operator
  // and with `?:` without a conversion step.
  'str.contains': {
    args: ['string', 'string'], returns: 'number', fn: (s, sub) => (s.includes(sub) ? 1 : 0),
  },
  'str.startswith': {
    args: ['string', 'string'], returns: 'number', fn: (s, pre) => (s.startsWith(pre) ? 1 : 0),
  },
  // ⭐ `endswith` IS HERE THOUGH NEITHER ACCEPTANCE SCRIPT USES IT, and that is
  // a deliberate exception to "implement only what was measured". It is the
  // declared pair of `startswith` in `PINE_TEXT_PREDICATE`, so without it a
  // member gets `str.startswith` working over a mutable value and
  // `str.endswith` refused beside it — a refusal that is false about its own
  // neighbour, which this codebase records as the thing that teaches a reader
  // to distrust every refusal in the file.
  'str.endswith': {
    args: ['string', 'string'], returns: 'number', fn: (s, suf) => (s.endsWith(suf) ? 1 : 0),
  },
  'str.length': { args: ['string'], returns: 'number', fn: (s) => s.length },

  // ── W4-T11: positions, parts and numbers over RUNTIME text ──
  // `afterDoor: true` = added after master 685b5e91d7: the front end asks `objectDoorRefuses`
  // before lowering it, so the C18 object door keeps master's answer (objectDoorGate.test.js).
  // `variants` maps a GIVEN argument count below `args.length` to the entry that
  // answers it (`WS_TEXT_FNS`): Pine's optional trailing arguments, one arity per
  // entry because the VM checks arity against the declaration.
  'str.substring': {
    args: ['string', 'number', 'number'], returns: 'string', fn: substringOf,
    afterDoor: true,
    variants: { 2: 'str.substring/from' },
  },
  'str.replace': {
    args: ['string', 'string', 'string', 'number'], returns: 'string', fn: replaceNth,
    afterDoor: true,
    variants: { 3: 'str.replace/first' },
  },
  'str.tonumber': { args: ['string'], returns: 'number', fn: toNumber, afterDoor: true },
  'str.pos': { args: ['string', 'string'], returns: 'number', fn: posOf, afterDoor: true },
  'str.repeat': { args: ['string', 'number', 'string'], returns: 'string', fn: repeatText, afterDoor: true, variants: { 2: 'str.repeat/plain' } },
  'str.match': { args: ['string', 'string'], returns: 'string', fn: matchText, afterDoor: true },
  // ⭐⭐ ENGINE 135 — a number of seconds as a timeframe's text (`timeframeText`)
  'timeframe.from_seconds': { args: ['number'], returns: 'string', fn: timeframeText, afterDoor: true },
})

/** The shorter spellings of the optional-argument entries above, and the
 *  `str.format_time` with all three arguments (the front end writes the ones left out). */
export const WS_TEXT_FNS = Object.freeze({
  'str.substring/from': {
    args: ['string', 'number'], returns: 'string', fn: (s, b) => substringOf(s, b, s.length),
  },
  'str.replace/first': {
    args: ['string', 'string', 'string'], returns: 'string', fn: (s, t, r) => replaceNth(s, t, r, 0),
  },
  'str.repeat/plain': { args: ['string', 'number'], returns: 'string', fn: (s, n) => repeatText(s, n, '') },
  'str.format_time/zone': { args: ['number', 'string', 'string'], returns: 'string', fn: formatTime },
  // ⭐⭐ ENGINE 135 — `timeframe.in_seconds(tf)` of a text the run works out; the front end hands the chart's own
  // seconds beside it, which is what `""` answers (`hist-check-24`)
  'timeframe.in_seconds/run': { args: ['string', 'number'], returns: 'number', fn: timeframeTextSeconds },
})

/**
 * ⭐⭐ RT5 — `str.tostring` FOR A RUN THAT DRAWS (`objectsInRun`), and ONLY there.
 *
 * Kept OUT of `TEXT_FNS` on purpose: that table drives the front end's route
 * decision (`producesText`) for every build, and adding a name there changes what
 * every other runtime document compiles. The front end emits these two names only
 * when the run draws its own objects.
 *
 * ⭐ ONE FORMATTER: `objectRuntime.formatNumber`, the host object lane's own
 * (`#`/`0` patterns; no format = ten decimals trimmed, C43). A text argument is
 * itself.
 */
/** ⭐ ENGINE 159 — a pattern the run chooses or puts together (`up ? "{0}\n" : "\n{0}"`, `"{0,number,0." + digits + "}"`): read on the bar that prints it, by the
 *  same reader, and each value as the written pattern's own parts print it. One it cannot read stops the run there. */
export const FORMAT_VALUES_MAX = 10
const formatOf = (pattern, ...given) => {
  const read = compileMessagePattern(pattern, given.length, { dates: true })
  if (!read.ok) throw new PineRuntimeError(`\`str.format\`: the pattern \`${pattern}\` is not read (${read.why})`)
  return read.parts.map((p) => (p.lit !== undefined ? p.lit
    : p.date !== undefined ? RUN_TEXT_FNS['str.format/date'].fn(given[p.arg], p.date) : RUN_TEXT_FNS['str.format/part'].fn(given[p.arg], p.fmt || ''))).join('')
}
export const RUN_TEXT_FNS = Object.freeze({
  ...Object.fromEntries(Array.from({ length: FORMAT_VALUES_MAX }, (_, k) => [`str.format/of${k + 1}`, { args: ['string', ...Array(k + 1).fill('any')], returns: 'string', fn: formatOf }])),
  'str.tostring': {
    args: ['any'],
    returns: 'string',
    // (engine 135: a collection printed nothing at all; a list of numbers is its elements, anything else stops by name)
    fn: (v) => (typeof v === 'string' ? enumTitleOf(v) : typeof v === 'number' ? runNumberText(v) : v ? listText(v, '', 0) : ''),
  },
  // ⭐⭐ ENGINE 135 — a `bool` (`hist-check-25`, `-26`) and a list of numbers (`hist-check-24`)
  'str.tostring/bool': {
    args: ['number', 'number'], returns: 'string', fn: (v, na) => (na && Number.isNaN(v) ? 'NaN' : v ? 'true' : 'false'),
  },
  // one `{N}` of `str.format`
  'str.format/part': {
    args: ['any', 'string'], returns: 'string',
    fn: (v, f) => {
      if (typeof v === 'string') return enumTitleOf(v)
      const s = typeof v === 'number' ? formatMessageNumber(v, f || undefined) : null
      if (s === null) throw new PineRuntimeError(`\`str.format\` of ${typeof v === 'number' ? v : 'this value'}: no reading settles its text (${typeof v === 'number' ? messageNumberWhy(v, f || undefined) : 'format:value'})`)
      return s
    },
  },
  // `{N,date,…}` (`hist-check-39`, `-40`): UTC
  'str.format/date': {
    args: ['number', 'string'], returns: 'string',
    fn: (v, f) => {
      const s = messageDateText(v, f)
      if (s === null) throw new PineRuntimeError(`\`str.format\` of a date: ${v} is not a time TradingView was asked to print`)
      return s
    },
  },
  // `color.r/g/b/t` of a colour the run holds (`hist-check-36`)
  'color.channel/run': {
    args: ['number', 'number'], returns: 'number',
    fn: (c, i) => {
      if (Number.isNaN(c)) return i === 3 ? 100 : 0
      if (themeColourOfPacked(c) !== null) {
        throw new PineRuntimeError('a part of the chart\'s own background or text colour, which the computation does not know')
      }
      const u = unpackColor(c >>> 0)
      return i === 3 ? byteTransparency(u.transparencyByte) : [u.r, u.g, u.b][i]
    },
  },
  'str.tostring/list': { args: ['any', 'string', 'number'], returns: 'string', fn: listText },
  // `bool(x)` of a number in v5: a blank number is a blank bool (`hist-check-34`)
  'bool/v5': { args: ['number'], returns: 'number', fn: (v) => (Number.isNaN(v) ? NaN : v !== 0 ? 1 : 0) },
  'str.tostring/fmt': {
    args: ['any', 'string'],
    returns: 'string',
    fn: (v, f) => (typeof v === 'string' ? v : typeof v === 'number' ? runNumberText(v, f) : ''),
  },
  // ⭐⭐ ENGINE 135 — a format the run chooses (`dp == 0 ? "#" : "#.##"`, `big ? format.volume : "#"`; `hist-check-40` row 57);
  // the third is the symbol's tick, for `format.mintick`
  'str.tostring/any': {
    args: ['any', 'string', 'string'],
    returns: 'string',
    fn: (v, f, tick) => {
      if (typeof v === 'string') return enumTitleOf(v)
      // ⭐ ENGINE 148 (`hist-check-306`) — a list of numbers takes the pattern in each place, as one written there does
      if (v !== null && typeof v === 'object') {
        if (isMatrix(v) || !f || !isPlainNumberPattern(f)) throw new PineRuntimeError('`str.tostring` of a list or a record with a format chosen while running: TradingView was not asked what that prints')
        return listText(v, f, 0)
      }
      if (typeof v !== 'number') return ''
      // …and an empty or a missing format is no format
      if (!f) return runNumberText(v)
      return f === 'mintick' ? runTickText(v, tick) : runNumberText(v, f)
    },
  },
  // ⭐⭐ TC — `str.tostring(x, format.mintick)`: the binding's own tick TEXT (the front end hands
  // `syminfo.mintick`'s witnessed decimal text, `bind.js::SYMBOL_TICK_SIZE`, or '' where the
  // symbol settles none) through the host lane's ONE tick formatter (`tickNumberText`, CBC-FMT
  // S10 T08-T12: `n / tick` rounded in binary, the tick's decimals kept). Withheld BY NAME
  // (`tickNumberWhy`) exactly where that formatter withholds.
  'str.tostring/mintick': {
    args: ['any', 'string'],
    returns: 'string',
    fn: (v, tick) => (typeof v === 'string' ? v : typeof v === 'number' ? runTickText(v, tick) : ''),
  },
  // ⭐⭐ CENSUS-RT-TEXT — `str.tostring(x, format.volume)`: the host lane's ONE volume formatter
  // (`pineTextFormat.js::volumeNumberText`).
  'str.tostring/volume': {
    args: ['any'],
    returns: 'string',
    fn: (v) => (typeof v === 'string' ? enumTitleOf(v) : typeof v === 'number' ? volumeNumberText(v) : ''),
  },
})

/** ⭐⭐ CBC-FMT — a number this lane prints, or a NAMED stop. ⛔ The one formatter answers
 *  `null` where no capture settles the text (`formatNumberWhy`: a tie the two readings
 *  part on, a negative zero, a magnitude past 1e21 …); that `null` used to enter the run as
 *  a value and reach `+` (`OP.CONCAT`), which threw an unnamed VM error, or a drawing's
 *  `text`, which threw an unnamed drawing error. It now stops the run BY THAT NAME: a run
 *  that draws keeps its plots and withholds its drawings under it (`runtimeColumns.js`,
 *  RT5), and one that does not is refused under it. */
function runNumberText(v, f) {
  const s = formatNumber(v, f)
  if (s !== null) return s
  const why = formatNumberWhy(v, f) || 'format:withheld'
  const err = new Error(`\`str.tostring\` of ${v}${f ? ` through "${f}"` : ''} has no text a capture settles (${why}), so it is not printed rather than printed differently`)
  err.guard = why
  throw err
}

/** ⭐⭐ ENGINE 135 — `[a, b]`; a matrix is one such row to a line (`hist-check-24`, `-33`, `-34`: numbers, texts without quotes,
 *  `true` / `false`, `NaN` for a blank number, `[]` for an empty list, the number pattern in each place). */
function listText(v, f, bools) {
  const cell = (x) => (typeof x === 'string' ? x : bools ? (Number.isNaN(x) ? 'NaN' : x ? 'true' : 'false')
    : typeof x === 'number' ? runNumberText(x, f || undefined) : null)
  const row = (xs) => {
    const out = Array.from(xs, cell)
    if (!out.includes(null)) return `[${out.join(', ')}]`
    const err = new Error('`str.tostring` of a list of drawings, colours or records is not printed here')
    err.guard = 'format:withheld'
    throw err
  }
  if (!isMatrix(v)) return row(v)
  return v.cells.map(row).join('\n')
}

/** ⭐ TC — a number at the symbol's tick, or a NAMED stop (`runNumberText`'s rule). */
function runTickText(v, tick) {
  const s = tickNumberText(v, tick)
  if (s !== null) return s
  const why = tickNumberWhy(v, tick) || 'format:withheld'
  const err = new Error(`\`str.tostring\` of ${v} through \`format.mintick\` has no text a capture settles (${why}), so it is not printed rather than printed differently`)
  err.guard = why
  throw err
}

/**
 * ⭐⭐ P3 WS-B — PINE'S CLOCK OVER AN INSTANT THE RUN COMPUTES (`clockFns.js`).
 *
 * `timestamp(zone, y, mo, d, h, mi, s)` and `<field>(t, zone)` for the seven
 * calendar fields. They ride `OP.TEXT` because it is this VM's one TYPED builtin
 * op — operand kinds declared per entry and checked at one site — and a zone is
 * text; each RETURNS A NUMBER (UNIX milliseconds, or the field), so nothing
 * textual survives. ⛔ Kept OUT of `TEXT_FNS` for the reason `RUN_TEXT_FNS` is:
 * that table is the front end's admission list by Pine NAME, and these names
 * (`timestamp/zone`, `year/instant`) are this lane's spellings, emitted only by
 * the front end after it has read the call's arguments and canonicalised the zone
 * (`clockFns.js::canonicalZone`).
 */
const num6 = ['number', 'number', 'number', 'number', 'number', 'number']
export const CLOCK_TEXT_FNS = Object.freeze({
  'timestamp/zone': { args: ['string', ...num6], returns: 'number', fn: (z, y, mo, d, h, mi, s) => timestampMs(z, y, mo, d, h, mi, s) },
  // (engine 141) a length of 0 stops the script where the call runs, and only there (`Hist Check 68`: in an arm not taken it raises nothing)
  'length/zero': { args: ['string', 'number'], returns: 'number',
    fn: (name, length) => { throw new PineRuntimeError(`Invalid value of the 'length' argument (${length}) in the '${name}' function. It must be > 0. TradingView stops the script here too`) } },
  // (engine 139) the timeframe's text, which clock, what this chart does not answer (`{code: why}` as JSON), then a value per `PICKED_TFS`
  // (engine 148) the daily bar, the one before it, -1 / 1 for the day before or after it, 1 for the close
  'time/sessions': { args: ['number', 'number', 'number', 'number'], returns: 'number',
    fn: (t, before, step, closing) => sessionInstantFrom(t, before, step, closing === 1) },
  // (engine 153) the daily bar, the period, how many of them back (ahead where negative), 1 for the close
  'time/periods': { args: ['number', 'string', 'number', 'number'], returns: 'number',
    fn: (t, code, step, closing) => periodInstantFrom(t, code, step, closing === 1) },
  // (engine 148) `timeframe.change(tf)` with a timeframe that itself changes: where the text is another than on the bar before, the bar's
  // opening time on its own timeframe against that bar's on its own (`hist-check-300` a5)
  'timeframe/changed': { args: ['string', 'any', 'number', 'number', 'number'], returns: 'number',
    fn: (tf, past, same, now, then) => {
      const before = typeof past === 'string' ? past : '' // a missing one is the chart's own, whose opening time is missing on bar 0 only
      if ((before === '' && Number.isNaN(then)) || pickedTfAt(tf) === pickedTfAt(before)) return same
      if (Number.isNaN(now) || Number.isNaN(then)) throw new PineRuntimeError(`\`timeframe.change("${tf}")\` where the bar before asked "${before}": this chart does not hold the opening time of one of them`)
      return now !== then ? 1 : 0
    } },
  // (engine 157) the minutes a timeframe's text stands for beside a session (`hist-check-685` p10, p13)
  'timeframe/session': { args: ['any', 'string'], returns: 'number',
    fn: (tf, name) => {
      const n = typeof tf === 'string' ? sessionMinutesAt(tf) : null
      if (n === null) throw new PineRuntimeError(`\`${name}\` with a session on the timeframe ${typeof tf === 'string' ? `"${tf}"` : '`na`'}: that is not one of the timeframes read here`)
      return n
    } },
  // a timeframe an `if` or a `switch` chose, handed on as it is
  'timeframe/chosen': { args: ['any', 'string'], returns: 'string',
    fn: (v, name) => {
      if (typeof v === 'string') return v
      // ⭐ ENGINE 148 — `timeframe.change` reads a missing one as the chart's own (`hist-check-300` a3, a5)
      if (name === 'timeframe.change') return ''
      throw new PineRuntimeError('a timeframe no line chose (`na`): TradingView was not asked what a missing one is')
    } },
  // (engine 157) `opened` and `before`, when this bar of a daily chart and the one before opened (-1 on other charts): a number of days, weeks or months no
  // column holds is counted from them, as the timeframe written out is (`hist-check-686`)
  'time/picked': { args: ['string', 'string', 'string', 'number', 'number', ...PICKED_TFS.map(() => 'number')], returns: 'number',
    fn: (text, name, missing, opened, before, ...values) => {
      const i = pickedTfAt(text)
      const counted = !(opened > 0) || (i >= 0 && !(missing !== '' && JSON.parse(missing)[PICKED_TFS[i]] !== undefined)) ? null : periodCodeOf(text)
      if (counted !== null) {
        const at = (t) => (Number.isNaN(t) ? NaN : periodInstantFrom(t, counted, 0, name === 'time_close'))
        return name !== 'timeframe.change' ? at(opened) : !Number.isNaN(before) && at(opened) !== at(before) ? 1 : 0
      }
      if (name === '') return i < 0 || (missing !== '' && JSON.parse(missing)[PICKED_TFS[i]] !== undefined) ? NaN : values[i] // (read by `timeframe/changed`)
      const why = i < 0 ? 'it is not one of the timeframes read here' : missing === '' ? undefined : JSON.parse(missing)[PICKED_TFS[i]]
      if (why !== undefined) throw new PineRuntimeError(`\`${name}("${text}")\`: ${why}`)
      return values[i]
    } },
  // (engine 149) a zone's text as this engine names it (`canonicalZone`); one it does not know stops the run by name
  // ⭐ a missing one is the exchange's (`hist-check-134` a3, NYSE:RDDT daily and 60 minutes: 361 and 835 bars with none), 1 where that is New York
  'zone/of': { args: ['any', 'number'], returns: 'string',
    fn: (v, newYork) => {
      const z = typeof v === 'string' ? canonicalZone(v) : null
      if (z !== null) return z
      if (typeof v !== 'string' && newYork === 1) return 'exchange'
      throw new PineRuntimeError(typeof v === 'string' ? `a clock was read in "${v}", a time zone not read here`
        : 'a clock was read in a time zone no line chose (`na`), the exchange\'s, and this chart\'s exchange is not known here to be in New York')
    } },
  // (engine 149) the bar's opening instant, the chart's own bar length in seconds, how many bars ahead, the open of its day, 1 for `time_close`, the timeframe asked (`''`: the chart's own)
  'time/ahead': { args: ['number', 'number', 'number', 'number', 'number', 'string'], returns: 'number',
    fn: (t, own, ahead, day, closing, period) => {
      const bar = barAhead(t, own, ahead, day, period)
      if (typeof bar === 'string') throw new PineRuntimeError(`\`${closing === 1 ? 'time_close' : 'time'}\` of a bar still to come: ${bar}`)
      if (closing === 1 && bar.closes === null) throw new PineRuntimeError('`time_close` of a day or a month still to come, on a chart inside a day, was never read on TradingView')
      return closing === 1 ? bar.closes : bar.opens
    } },
  // (engine 139) the bar's opening instant, the chart's own bar length in seconds, minutes, the open of its day (0 for the chart's own timeframe), session, zone, 1 for `time_close`, 1 before v5
  'time/session': { args: ['number', 'number', 'number', 'number', 'string', 'string', 'number', 'number'], returns: 'number',
    fn: (t, own, minutes, day, text, zone, closing, weekdays) => {
      const session = sessionOf(text, weekdays === 1)
      if (typeof session === 'string') throw new PineRuntimeError(`\`${closing === 1 ? 'time_close' : 'time'}\`: ${session}`)
      return Number.isNaN(day) ? NaN : sessionInstant(t, own, minutes, session, zone, closing === 1)
    } },
  ...Object.fromEntries(INSTANT_FIELDS.map((f) => [`${f}/instant`, {
    args: ['number', 'string'], returns: 'number', fn: (t, z) => instantField(f, t, z),
  }])),
  // ⭐⭐ SMALL BUILT-INS — the week of the year is ISO 8601's: Monday weeks, week 1 the one that holds the year's first Thursday,
  // on the zone's calendar (`vw-bi-weekofyear-spy-1d-2026-11-19`: 8,511 bars and all five of its columns).
  'weekofyear/instant': {
    args: ['number', 'string'], returns: 'number',
    fn: (t, z) => {
      const [y, m, d] = ['year', 'month', 'dayofmonth'].map((f) => instantField(f, t, z))
      if (!Number.isFinite(y)) return NaN
      const day = Date.UTC(y, m - 1, d) / 86400000
      const thursday = day - ((day + 3) % 7) + 3 // 1970-01-01, day 0, was a Thursday
      return Math.floor((thursday - Date.UTC(new Date(thursday * 86400000).getUTCFullYear(), 0, 1) / 86400000) / 7) + 1
    },
  },
})

/** Every text op the VM can execute: the shared table plus the run-only ones. */
export const TEXT_IMPL = Object.freeze({ ...TEXT_FNS, ...WS_TEXT_FNS, ...RUN_TEXT_FNS, ...CLOCK_TEXT_FNS })

/** The names this lane serves, for the front end's admission check. */
export const TEXT_NAMES = Object.freeze(Object.keys(TEXT_FNS))

/** Does this call PRODUCE text? Used by the front end's route decision — a call
 *  returning a number composes with ordinary arithmetic and needs no text
 *  routing, while one returning a string must stay out of the columnar lane. */
export const producesText = (name) => (
  name === 'str.format_time'
  || (Object.prototype.hasOwnProperty.call(TEXT_FNS, name) && TEXT_FNS[name].returns === 'string'))
