// app/src/components/chart/engine/ast/pineBuiltinSources.js
//
// ─── ⭐⭐ A BUILT-IN WHOSE RULE IS WRITTEN IN PINE, READ AS THAT PINE (2026-12-12) ───
//
// TradingView's reference prints `ta.sar` as an ordinary Pine function (`pine_sar`, tradingview.com/pine-script-reference,
// `ta.sar`). On the runtime lane a call of it is read as that function, so every rule the lane already keeps for a script's
// own functions (one state per call site, the start of history, a call that does not run on every bar, the member's
// settings) holds for it, and no kernel is written twice.
//
// ⭐ FROM CAPTURES: `vw-ta-sar` (Pine v6) and `vw-ta-sar-v1` / `-v3` / `-v4` / `-v5`, NYSE:RDDT and AMEX:SPY daily from the
// listing, at four settings: this text equals TradingView on every bar. ⛔ Pine v2 was not captured and refuses as before.
// Rail: runtime/__tests__/taSar.test.js.

/** `ta.sar`, as the reference prints it. `name` is the spliced spelling no script can write by accident. The reference's
 *  `math.max(a, b)` is written `a > b ? a : b`, which every Pine version reads alike (before v5 `max` is a function, and
 *  it is this function's third parameter). */
const SAR = (name) => `${name}(start, inc, max) =>
    var float result = na
    var float maxMin = na
    var float acceleration = na
    var bool isBelow = false
    bool isFirstTrendBar = false
    if bar_index == 1
        if close > close[1]
            isBelow := true
            maxMin := high
            result := low[1]
        else
            isBelow := false
            maxMin := low
            result := high[1]
        isFirstTrendBar := true
        acceleration := start
    result := result + acceleration * (maxMin - result)
    if isBelow
        if result > low
            isFirstTrendBar := true
            isBelow := false
            result := high > maxMin ? high : maxMin
            maxMin := low
            acceleration := start
    else
        if result < high
            isFirstTrendBar := true
            isBelow := true
            result := low < maxMin ? low : maxMin
            maxMin := high
            acceleration := start
    if not isFirstTrendBar
        if isBelow
            if high > maxMin
                maxMin := high
                acceleration := acceleration + inc < max ? acceleration + inc : max
        else
            if low < maxMin
                maxMin := low
                acceleration := acceleration + inc < max ? acceleration + inc : max
    if isBelow
        result := result < low[1] ? result : low[1]
        if bar_index > 1
            result := result < low[2] ? result : low[2]
    else
        result := result > high[1] ? result : high[1]
        if bar_index > 1
            result := result > high[2] ? result : high[2]
    result
`

/** ⭐ `ta.pivot_point_levels(type, anchor)` — the eleven levels [P, R1, S1, … R5, S5] of the period that ended where `anchor` was last
 *  true, `na` before the first and for a level the type does not have. The reference gives no formula; each one here is READ: all six
 *  types, all eleven levels, on every bar of `vw-bi-pivot-point-levels-a` / `-b` (NYSE:RDDT and AMEX:SPY daily from the listing, a
 *  weekly anchor, Pine v6), and v5 on `hist-check-123` d3 (a monthly one). Woodie alone reads the new period's open; DM the ended
 *  period's own.
 *  ⭐ ENGINE 149 — `developing = true` reads the period being built instead, this bar included (`hist-check-342`, NYSE:CRCL daily from
 *  its first bar: Traditional, Classic, Camarilla and DM, every bar, before the first anchor too). ⛔ Woodie has no such form: TradingView's
 *  reference says the call stops. */
const PIVOTS = (k, tail) => (name) => `${name}(type, anchor${tail ? ', developing' : ''}) =>
    var float op = na
    var float hi = na
    var float lo = na
    var float cl = na
    var float ${k}o = na
    var float ${k}h = na
    var float ${k}l = na
    var float ${k}c = na
    var float next = na
    if anchor
        ${k}o := op
        ${k}h := hi
        ${k}l := lo
        ${k}c := cl
        next := open
        op := open
        hi := high
        lo := low
    else
        op := na(op) ? open : op
        hi := na(hi) ? high : math.max(hi, high)
        lo := na(lo) ? low : math.min(lo, low)
    cl := close
${tail}    float d = h - l
    float p = (h + l + c) / 3
    float x = c == o ? h + l + 2 * c : c > o ? 2 * h + l + c : 2 * l + h + c
    float w = (h + l + 2 * next) / 4
    float none = na
    if type == "Traditional"
        array.from(p, 2 * p - l, 2 * p - h, p + d, p - d, 2 * p + h - 2 * l, 2 * p - 2 * h + l, 3 * p + h - 3 * l, 3 * p - 3 * h + l, 4 * p + h - 4 * l, 4 * p - 4 * h + l)
    else if type == "Fibonacci"
        array.from(p, p + 0.382 * d, p - 0.382 * d, p + 0.618 * d, p - 0.618 * d, p + d, p - d, none, none, none, none)
    else if type == "Woodie"
        array.from(w, 2 * w - l, 2 * w - h, w + d, w - d, h + 2 * (w - l), l - 2 * (h - w), h + 2 * (w - l) + d, l - 2 * (h - w) - d, none, none)
    else if type == "Classic"
        array.from(p, 2 * p - l, 2 * p - h, p + d, p - d, p + 2 * d, p - 2 * d, p + 3 * d, p - 3 * d, none, none)
    else if type == "DM"
        array.from(x / 4, x / 2 - l, x / 2 - h, none, none, none, none, none, none, none, none)
    else if type == "Camarilla"
        array.from(p, c + 1.1 * d / 12, c - 1.1 * d / 12, c + 1.1 * d / 6, c - 1.1 * d / 6, c + 1.1 * d / 4, c - 1.1 * d / 4, c + 1.1 * d / 2, c - 1.1 * d / 2, h / l * c, 2 * c - h / l * c)
    else
        runtime.error("ta.pivot_point_levels: a type TradingView does not have")
        array.from(none)
`

/** version → the call's spelling → its source. */
const DEVELOPING = `    if developing and type == "Woodie"
        runtime.error("ta.pivot_point_levels: Woodie levels have no developing form")
    float o = developing ? op : ended_o
    float h = developing ? hi : ended_h
    float l = developing ? lo : ended_l
    float c = developing ? cl : ended_c
`
const PIVOTS_ENTRY = Object.freeze({ byArgs: Object.freeze({
  2: Object.freeze({ name: '__uct_pivot_point_levels', source: PIVOTS('', '') }),
  3: Object.freeze({ name: '__uct_pivot_point_levels_developing', source: PIVOTS('ended_', DEVELOPING) }) }) })
const SAR_ENTRY = Object.freeze({ name: '__uct_ta_sar', source: SAR })
// ⭐ v1 is a script with no version line. ⛔ v2 was not captured and refuses.
const BUILTIN_SOURCES = new Map([
  [6, Object.freeze({ 'ta.sar': SAR_ENTRY, 'ta.pivot_point_levels': PIVOTS_ENTRY })],
  [5, Object.freeze({ 'ta.sar': SAR_ENTRY, 'ta.pivot_point_levels': PIVOTS_ENTRY })],
  [4, Object.freeze({ sar: SAR_ENTRY })], [3, Object.freeze({ sar: SAR_ENTRY })], [null, Object.freeze({ sar: SAR_ENTRY })],
])
/** Before v4 both arms of a `?:` run on every bar, and a `sar` in one was captured doing so. From v4 only the arm read runs. */
const armsRunEveryBar = (version) => version === null || version === 3

const BLOCK_HEADS = new Set(['if', 'else', 'for', 'while', 'switch'])
const isPunct = (t, v) => !!t && t.kind === 'punct' && t.value === v

/** Does the call at token `at` run on every bar? ⛔ Only then is it read: in code that skips
 *  bars TradingView's answer (Pine v4 and v5, captured) is neither the every-bar value nor the rule run on the runs alone. Not in a block (an `if`, a
 *  loop), and not after a `?`, `and` or `or` that can leave it out (an earlier ARGUMENT's `?` does not).
 *  ⭐ ENGINE 152 — in a script's own function it does where it stands on a line of the body itself and every call of that function runs on
 *  every bar, by this same rule (`hist-check-516`, NYSE:RDDT daily from the listing: one line or many, two levels deep, two calls apart, and
 *  inside a weekly request, each the plain call's value on all 694 bars). `hist-check-10`'s function called on some bars stays out,
 *  and so does Pine v1 and v3, where no function was captured.
 *  ⭐ ENGINE 153 — a value a request asks for is worked out on every bar of the request's own, whatever block the request stands in
 *  (`hist-check-579`: pivot levels of the month, and `-516`'s weekly `sar`). */
function runsEveryBar(tokens, indents, start, at, version) {
  const asked = version >= 4 ? askedFrom(tokens, start, at) : -1
  if (asked >= 0) return alwaysReached(tokens, asked, at, version)
  const head = tokens[start]
  const fn = functionAt(tokens, start)
  if (fn) return version >= 4 && fn.arrow < at && runsInBody(tokens, indents, fn, at, version)
  if (indents[head.line - 1] > 0 || ['else', 'for', 'while', 'switch'].includes(String(head.value))) return false
  if (indents[tokens[at].line - 1] > 0 && BLOCK_HEADS.has(String(head.value))) return false
  for (let i = start; i < at; i += 1) if (isPunct(tokens[i], '=>')) return false
  return alwaysReached(tokens, start, at, version)
}
/** Where the arguments of the request that holds token `at` begin, or -1. */
function askedFrom(tokens, start, at) {
  let depth = 0
  for (let i = at - 1; i > start; i -= 1) {
    if (isPunct(tokens[i], ')') || isPunct(tokens[i], ']')) depth += 1
    else if (isPunct(tokens[i], '(') || isPunct(tokens[i], '[')) {
      if (depth) depth -= 1
      else if (isPunct(tokens[i], '(') && ['request.security', 'security'].includes(String(tokens[i - 1].value))) return i + 1
    }
  }
  return -1
}
/** Is `line` the head `if name` (or the `else` of one) of a function's own `simple` parameter? Its value is fixed before the first bar, so
 *  the block runs on every bar or on none. */
function simpleHead(tokens, fn, line, before) {
  const head = String(tokens[line].value) === 'else' && tokens[line + 1] && tokens[line + 1].line > tokens[line].line ? before : line
  if (head < 0 || String(tokens[head].value) !== 'if' || !tokens[head + 2] || tokens[head + 2].line === tokens[head + 1].line) return false
  for (let i = fn.start + 2; i < fn.arrow; i += 1) {
    if (tokens[i].value === tokens[head + 1].value && tokens[head + 1].kind === 'ident') return tokens.slice(Math.max(fn.start + 2, i - 2), i).some((t) => String(t.value) === 'simple')
  }
  return false
}
/** Is the token at `at` reached whenever its statement, which starts at `start`, runs? */
function alwaysReached(tokens, start, at, version) {
  let depth = 0
  let past = false   // an earlier argument of the bracket being read
  for (let i = at - 1; i >= start; i -= 1) {
    const t = tokens[i]
    if (isPunct(t, ')') || isPunct(t, ']')) { depth += 1; continue }
    if (isPunct(t, '(') || isPunct(t, '[')) { if (depth) depth -= 1; else past = false; continue }
    if (depth) continue
    if (isPunct(t, ',')) past = true
    else if (!past && ['and', 'or'].includes(String(t.value))) return false
    else if (!past && !armsRunEveryBar(version) && (isPunct(t, '?') || isPunct(t, ':'))) return false
  }
  return true
}
/** The function a top-level statement defines, `name(…) =>`: its name and where its body starts; null for any other statement. */
function functionAt(tokens, start) {
  if (!tokens[start] || tokens[start].kind !== 'ident' || !isPunct(tokens[start + 1], '(') || !definesHere(tokens, start)) return null
  let i = start + 1
  while (!isPunct(tokens[i], '=>')) i += 1
  return { name: String(tokens[start].value), start, arrow: i }
}
/** Does the token at `at`, in the body of `fn`, run on every bar: on a line of the body itself, with every call of `fn` running on every bar? */
function runsInBody(tokens, indents, fn, at, version) {
  const indentOf = (t) => indents[t.line - 1] || 0
  const first = tokens[fn.arrow + 1]
  let line = fn.arrow + 1
  let before = -1
  let depth = 0
  for (let i = fn.arrow + 1; i <= at; i += 1) {
    if (depth === 0 && tokens[i].line !== tokens[i - 1].line && indentOf(tokens[i]) <= indentOf(first) && i !== line) { before = line; line = i }
    if (isPunct(tokens[i], '(') || isPunct(tokens[i], '[')) depth += 1
    else if (isPunct(tokens[i], ')') || isPunct(tokens[i], ']')) depth = Math.max(0, depth - 1)
  }
  // (a deeper line is a block's, whose head is then among the words before it, or a wrapped one's)
  const own = tokens.slice(simpleHead(tokens, fn, line, before) ? line + 1 : line, at)
  if (own.some((t) => BLOCK_HEADS.has(String(t.value)) || isPunct(t, '=>'))) return false
  if (!alwaysReached(tokens, line, at, version)) return false
  const calls = tokens.flatMap((t, i) => (i !== fn.start && t.kind === 'ident' && String(t.value) === fn.name && isPunct(tokens[i + 1], '(') ? [i] : []))
  // ⛔ a call spelled as a method (`x.f(…)`), and one above the definition or a second definition (an overload), are not read
  return calls.every((i) => i > at && !tokens[i].member && !isPunct(tokens[i - 1], '.') && !definesHere(tokens, i)
    && runsEveryBar(tokens, indents, statementStart(tokens, indents, i, indents.length), i, version))
}
/** The index of the top-level statement's first token that holds token `at`: at the margin, opening its line, in no bracket. */
function statementStart(tokens, indents, at, lines) {
  let start = 0
  let depth = 0
  for (let i = 0; i <= at; i += 1) {
    const t = tokens[i]
    const opens = i === 0 || tokens[i - 1].line !== t.line
    if (opens && depth === 0 && t.line <= lines && !(indents[t.line - 1] > 0) && !isPunct(t, ')') && !isPunct(t, ']')) start = i
    if (isPunct(t, '(') || isPunct(t, '[')) depth += 1
    else if (isPunct(t, ')') || isPunct(t, ']')) depth = Math.max(0, depth - 1)
  }
  return start
}

/** How many arguments does the call at token `at` give? */
function argsGiven(tokens, at) {
  let depth = 0
  let n = 1
  for (let i = at + 1; i < tokens.length; i += 1) {
    if (isPunct(tokens[i], '(') || isPunct(tokens[i], '[')) depth += 1
    else if (isPunct(tokens[i], ')') || isPunct(tokens[i], ']')) { depth -= 1; if (depth === 0) return i === at + 2 ? 0 : n }
    else if (depth === 1 && isPunct(tokens[i], ',')) n += 1
  }
  return n
}

/** Is the name at token `at` being defined here: `name(…) =>`? */
function definesHere(tokens, at) {
  let depth = 0
  for (let i = at + 1; i < tokens.length; i += 1) {
    if (isPunct(tokens[i], '(')) depth += 1
    else if (isPunct(tokens[i], ')') && (depth -= 1) === 0) return isPunct(tokens[i + 1], '=>')
  }
  return false
}

/** The lexed record with the called built-ins' functions spliced in, each before the top-level statement that first calls
 *  it, or the input unchanged. Their lines come after the script's own, as a linked library's do (`pineLibraries.js`). */
export function linkBuiltinSources(lexed, { lexPine }) {
  const version = lexed && Number.isFinite(lexed.version) ? lexed.version : null
  const held = BUILTIN_SOURCES.get(version)
  if (!held) return lexed
  const { tokens, indents } = lexed
  const base0 = Math.max((lexed.lines || []).length, indents.length)
  // the source the call at token `i` runs: its spelling's one, or the one for as many arguments as it gives (null: none)
  const entryAt = (i) => { const e = held[String(tokens[i].value)]; return e.byArgs ? e.byArgs[argsGiven(tokens, i)] || null : e }
  const at0 = tokens.flatMap((t, i) => (t.kind === 'ident' && !t.lib && !t.member && Object.hasOwn(held, String(t.value))
    && isPunct(tokens[i + 1], '(') && entryAt(i) !== null ? [i] : []))
  // (a script's own `sar(a, b, c) => …` is the function its calls name: it is left alone)
  if (at0.some((i) => definesHere(tokens, i))) return lexed
  // ⛔ ONE CALL THAT MAY NOT RUN ON EVERY BAR LEAVES THEM ALL, and the script refuses by name at `ta.sar`, as before
  if (!at0.length || !at0.every((i) => runsEveryBar(tokens, indents, statementStart(tokens, indents, i, base0), i, version))) return lexed
  const calls = new Map(at0.map((i) => [tokens[i], entryAt(i)]))
  const out = tokens.slice()
  const extraIndents = []
  const extraLines = []
  for (const entry of new Set(calls.values())) {
    const { name, source } = entry
    const text = source(name)
    const fn = lexPine(version === null ? `\n${text}` : `//@version=${version}\n${text}`)
    const at = out.findIndex((t) => calls.get(t) === entry)
    const start = statementStart(out, indents, at, base0)
    const lineBase = base0 + extraLines.length
    const anchor = out[start].index
    const spliced = fn.tokens.map((t, k) => ({ ...t, line: t.line + lineBase, index: anchor - 1 + (k + 1) / (fn.tokens.length + 1) }))
    for (const [k, l] of (fn.lines || text.split('\n')).entries()) { extraIndents.push(fn.indents[k] || 0); extraLines.push(l) }
    out.splice(start, 0, ...spliced)
  }
  for (let i = 0; i < out.length; i += 1) {
    const t = out[i]
    if (calls.has(t)) out[i] = { ...t, value: calls.get(t).name }
  }
  const pad = (list, fill) => [...list, ...Array.from({ length: base0 - list.length }, () => fill)]
  const linked = { ...lexed, tokens: out, indents: [...pad(indents, 0), ...extraIndents], lines: [...pad(lexed.lines || [], ''), ...extraLines] }
  // ⭐ the script's identity is its own tokens (`scriptKey`), never the spliced ones
  Object.defineProperty(linked.tokens, 'unlinked', { value: tokens.unlinked || tokens, enumerable: false })
  return linked
}
