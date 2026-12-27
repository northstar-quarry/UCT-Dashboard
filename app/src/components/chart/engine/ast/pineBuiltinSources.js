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
// listing, at four settings: this text equals TradingView on every bar; `hist-check-624` reads v2 (NYSE:RDDT daily from the listing).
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

/** ⭐⭐⭐ ENGINE 154 — `math.random(min, max, seed)` WITH A SEED IS A NUMBER ANYONE CAN WORK OUT: `min + (max - min) * nextDouble()` of the generator
 *  every Java program has (`java.util.Random`, its algorithm written in its documentation), one of its own per call and per seed, one step each
 *  time the call runs (`hist-check-626` and `-627`, NYSE:RDDT daily, 694 bars: seeds 4, 7, 8, 9, 21, 33, 100, 12345 and -5; in a block, a loop, a
 *  function and an arm; a seed that changes with the pass or with the bar). The 48-bit state is two halves of 24, so every product is exact.
 *  ⭐ With no seed (or seed 0) TradingView draws other numbers on every load, so no numbers are right: ours come from one generator the whole script
 *  shares, the same on every load, and the member is told (`randomNotesFor`). */
const RANDOM = (name) => `var array<float> ${name}_own = array.from(1502.0, 9123571.0)
${name}(min = 0.0, max = 1.0, seed = 0) =>
    var map<int, float> highs = map.new<int, float>()
    var map<int, float> lows = map.new<int, float>()
    float h = 0.0
    float l = 0.0
    bool own = na(seed) or seed == 0
    if own
        h := array.get(${name}_own, 0)
        l := array.get(${name}_own, 1)
    else if map.contains(highs, seed)
        h := map.get(highs, seed)
        l := map.get(lows, seed)
    else
        float a = math.floor(seed / 16777216.0)
        float b = seed - a * 16777216.0
        float p = 1502.0
        float q = 15525485.0
        float unit = 1.0
        for i = 1 to 24
            float a1 = a - math.floor(a / 2.0) * 2.0
            float b1 = b - math.floor(b / 2.0) * 2.0
            float p1 = p - math.floor(p / 2.0) * 2.0
            float q1 = q - math.floor(q / 2.0) * 2.0
            h := h + (a1 == p1 ? 0.0 : unit)
            l := l + (b1 == q1 ? 0.0 : unit)
            a := (a - a1) / 2.0
            b := (b - b1) / 2.0
            p := (p - p1) / 2.0
            q := (q - q1) / 2.0
            unit := unit * 2.0
    float x1 = l * 15525485.0 + 11.0
    float c1 = math.floor(x1 / 16777216.0)
    float y1 = h * 15525485.0 + l * 1502.0 + c1
    float l1 = x1 - c1 * 16777216.0
    float h1 = y1 - math.floor(y1 / 16777216.0) * 16777216.0
    float x2 = l1 * 15525485.0 + 11.0
    float c2 = math.floor(x2 / 16777216.0)
    float y2 = h1 * 15525485.0 + l1 * 1502.0 + c2
    float l2 = x2 - c2 * 16777216.0
    float h2 = y2 - math.floor(y2 / 16777216.0) * 16777216.0
    if own
        array.set(${name}_own, 0, h2)
        array.set(${name}_own, 1, l2)
    else
        map.put(highs, seed, h2)
        map.put(lows, seed, l2)
    min + (max - min) * (((h1 * 4.0 + math.floor(l1 / 4194304.0)) * 134217728.0 + h2 * 8.0 + math.floor(l2 / 2097152.0)) / 9007199254740992.0)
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
/** `anywhere`: one step each time the call runs, wherever it is written (`hist-check-627`), so no call of it holds the others back. */
const RANDOM_ENTRY = Object.freeze({ name: '__uct_random', source: RANDOM, anywhere: true })
// ⭐ v1 is a script with no version line.
const BUILTIN_SOURCES = new Map([
  [6, Object.freeze({ 'math.random': RANDOM_ENTRY, 'ta.sar': SAR_ENTRY, 'ta.pivot_point_levels': PIVOTS_ENTRY })],
  [5, Object.freeze({ 'math.random': RANDOM_ENTRY, 'ta.sar': SAR_ENTRY, 'ta.pivot_point_levels': PIVOTS_ENTRY })],
  [4, Object.freeze({ sar: SAR_ENTRY })], [3, Object.freeze({ sar: SAR_ENTRY })], [2, Object.freeze({ sar: SAR_ENTRY })], [null, Object.freeze({ sar: SAR_ENTRY })],
])
/** Before v4 both arms of a `?:` run on every bar, and a `sar` in one was captured doing so. From v4 only the arm read runs. */
const armsRunEveryBar = (version) => version === null || version === 2 || version === 3

const BLOCK_HEADS = new Set(['if', 'else', 'for', 'while', 'switch'])
const isPunct = (t, v) => !!t && t.kind === 'punct' && t.value === v

/** Does the call at token `at` run on every bar? ⛔ Only then is it read: in code that skips
 *  bars TradingView's answer (Pine v4 and v5, captured) is neither the every-bar value nor the rule run on the runs alone. Not in a block (an `if`, a
 *  loop), and not after a `?`, `and` or `or` that can leave it out (an earlier ARGUMENT's `?` does not).
 *  ⭐ ENGINE 152 — in a script's own function it does where it stands on a line of the body itself and every call of that function runs on
 *  every bar, by this same rule (`hist-check-516`, NYSE:RDDT daily from the listing: one line or many, two levels deep, two calls apart, and
 *  inside a weekly request, each the plain call's value on all 694 bars). `hist-check-10`'s function called on some bars stays out,
 *  and so does Pine v1 and v2, where no function was captured (v3: `hist-check-628` b1, b2).
 *  ⭐ ENGINE 153 — a value a request asks for is worked out on every bar of the request's own, whatever block the request stands in
 *  (`hist-check-579`: pivot levels of the month, and `-516`'s weekly `sar`).
 *  ⭐ ENGINE 154 — a block or an arm chosen by the script's settings alone runs on every bar or on none (`settledPlace`; `hist-check-627` c1..c6). */
function runsEveryBar(tokens, indents, start, at, version) {
  const asked = version >= 4 ? askedFrom(tokens, start, at) : -1
  if (asked >= 0) return alwaysReached(tokens, asked, at, version)
  const head = tokens[start]
  const fn = functionAt(tokens, start)
  if (fn) return version >= 3 && fn.arrow < at && runsInBody(tokens, indents, fn, at, version)
  const place = settledPlace(tokens, indents, start, at, null)
  if (place >= 0) return alwaysReached(tokens, place, at, version, (from, to) => settledTest(tokens, from, to, null))
  if (indents[head.line - 1] > 0 || ['else', 'for', 'while', 'switch'].includes(String(head.value))) return false
  if (indents[tokens[at].line - 1] > 0 && BLOCK_HEADS.has(String(head.value))) return false
  for (let i = start; i < at; i += 1) if (isPunct(tokens[i], '=>')) return false
  return alwaysReached(tokens, start, at, version, (from, to) => settledTest(tokens, from, to, null))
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
/** ⭐ ENGINE 154 — may the name at token `i` only hold what the member's settings say: a top-level `name = input…(…)` given once, or a parameter of
 *  `fn` that every call of it hands such a name or a written value? */
function settledName(tokens, i, fn) {
  const word = String(tokens[i].value)
  const at = fn ? paramsOf(tokens, fn).indexOf(word) : -1
  if (at >= 0) {
    const calls = tokens.flatMap((t, k) => (k !== fn.start && t.kind === 'ident' && String(t.value) === fn.name && isPunct(tokens[k + 1], '(') ? [k] : []))
    return calls.length > 0 && calls.every((k) => {
      const given = argAt(tokens, k + 1, at)
      return given !== null && given.to === given.from + 1 && (isWritten(tokens[given.from])
        || (tokens[given.from].kind === 'ident' && settledName(tokens, given.from, null)))
    })
  }
  const givenAt = tokens.flatMap((t, k) => (t.kind === 'ident' && String(t.value) === word && !t.member && !isPunct(tokens[k - 1], '.')
    && (isPunct(tokens[k + 1], '=') || isPunct(tokens[k + 1], ':=')) ? [k] : []))
  // (a named argument is spelled the same way: only a word that opens its line, or stands after its type, gives a value)
  const own = givenAt.filter((k) => !insideBrackets(tokens, k))
  const given = (tokens[own[0] + 3] || {}).line === (tokens[own[0]] || {}).line ? null : tokens[own[0] + 2]   // `name = "SAR"`, and nothing after it
  return own.length === 1 && isPunct(tokens[own[0] + 1], '=') && (isWritten(given) || /^input(\.(bool|string|int|float))?$/.test(String((tokens[own[0] + 2] || {}).value))
    && isPunct(tokens[own[0] + 3], '(')) && !tokens.some((t, k) => isPunct(t, '[') && k < i && tupleNames(tokens, k).includes(word))
}
const isWritten = (t) => !!t && (t.kind === 'string' || t.kind === 'number' || ['true', 'false'].includes(String(t.value)))
/** The names of a tuple the `[` at token `k` opens where it is given a value, `[a, b] = …`; else none. */
function tupleNames(tokens, k) {
  const out = []
  let i = k + 1
  for (; tokens[i] && !isPunct(tokens[i], ']'); i += 1) { if (tokens[i].kind === 'ident') out.push(String(tokens[i].value)); else if (!isPunct(tokens[i], ',')) return [] }
  return isPunct(tokens[i + 1], '=') ? out : []
}
function insideBrackets(tokens, k) {
  let depth = 0
  for (let i = k - 1; i >= 0; i -= 1) {
    if (isPunct(tokens[i], ')') || isPunct(tokens[i], ']')) depth += 1
    else if (isPunct(tokens[i], '(') || isPunct(tokens[i], '[')) { if (depth === 0) return true; depth -= 1 }
    else if (depth === 0 && tokens[i].line !== tokens[k].line) return false
  }
  return false
}
/** The names of a function's parameters, in order. */
function paramsOf(tokens, fn) {
  const out = []
  let depth = 0
  for (let i = fn.start + 1; i < fn.arrow; i += 1) {
    if (isPunct(tokens[i], '(') || isPunct(tokens[i], '[')) depth += 1
    else if (isPunct(tokens[i], ')') || isPunct(tokens[i], ']')) depth -= 1
    if (depth === 1 && tokens[i].kind === 'ident' && (isPunct(tokens[i + 1], ',') || isPunct(tokens[i + 1], '=') || (isPunct(tokens[i + 1], ')') && i + 2 === fn.arrow))) out.push(String(tokens[i].value))
  }
  return out
}
/** Where the `n`th argument of the call whose bracket is at `open` stands, or null. */
function argAt(tokens, open, n) {
  let depth = 0
  let k = 0
  let from = open + 1
  for (let i = open; i < tokens.length; i += 1) {
    if (isPunct(tokens[i], '(') || isPunct(tokens[i], '[')) depth += 1
    const closes = isPunct(tokens[i], ')') || isPunct(tokens[i], ']')
    if (closes) depth -= 1
    if ((closes && depth === 0) || (depth === 1 && isPunct(tokens[i], ','))) {
      if (k === n) return i > from ? { from, to: i } : null
      k += 1
      from = i + 1
      if (closes) return null
    }
  }
  return null
}
/** Do the words from `from` to `to` ask the settings and nothing else (`on`, `not on`, `kind == "SAR"`)? */
function settledTest(tokens, from, to, fn) {
  if (to <= from) return false
  let named = false
  for (let i = from; i < to; i += 1) {
    const t = tokens[i]
    if (isWritten(t) || ['not', 'and', 'or'].includes(String(t.value)) || ['==', '!=', '(', ')'].some((v) => isPunct(t, v))) continue
    if (t.kind !== 'ident' || isPunct(tokens[i + 1], '(') || !settledName(tokens, i, fn)) return false
    named = true
  }
  return named
}
/** ⭐ ENGINE 154 — where the reading of token `at`'s own line begins, when every block it stands in, up from the statement (or the body of `fn`)
 *  that starts at `start`, is chosen by the settings alone (an arm of a `switch` may be named by a word given one written value, `RST7 =>`); -1 when it stands in no block, or in one that is not. */
function settledPlace(tokens, indents, start, at, fn) {
  const lines = []
  let depth = 0
  for (let i = start; i <= at; i += 1) {
    const deep = indents[tokens[i].line - 1] || 0
    if (i === start || (depth === 0 && tokens[i].line !== tokens[i - 1].line && deep % 4 === 0)) lines.push({ from: i, deep })
    if (isPunct(tokens[i], '(') || isPunct(tokens[i], '[')) depth += 1
    else if (isPunct(tokens[i], ')') || isPunct(tokens[i], ']')) depth = Math.max(0, depth - 1)
  }
  const last = lines.length - 1
  if (last < 1 || lines[last].deep <= lines[0].deep) return -1
  const endOf = (n) => (n < last ? lines[n + 1].from : at)
  // the head's word (`x = if …`, `x := switch …`), after the name it gives
  const headAt = (n) => { let i = lines[n].from; while (i < endOf(n) && !isPunct(tokens[i], '=') && !isPunct(tokens[i], ':=') && !BLOCK_HEADS.has(String(tokens[i].value))) i += 1
    return BLOCK_HEADS.has(String((tokens[i] || {}).value)) ? i : i + 1 }
  let from = lines[last].from
  for (let n = last; lines[n].deep > lines[0].deep;) {
    let up = n - 1
    while (up >= 0 && lines[up].deep >= lines[n].deep) up -= 1
    if (up < 0) return -1
    // ⭐⭐ (2026-12-27) a line under an arm of a `switch` (`"PSAR" =>`, and its lines below it) stands where that arm does
    if (isPunct(tokens[endOf(up) - 1], '=>')) { n = up; continue }
    const word = String((tokens[headAt(up)] || {}).value)
    if (word === 'switch') {
      const what = headAt(up) + 1
      const asks = endOf(up) > what
      if (asks && !settledTest(tokens, what, endOf(up), fn)) return -1
      for (let k = up + 1; k <= n; k += 1) {
        if (lines[k].deep !== lines[n].deep) continue
        let arrow = lines[k].from
        while (arrow < endOf(k) && !isPunct(tokens[arrow], '=>')) arrow += 1
        if (!isPunct(tokens[arrow], '=>')) return -1
        if (arrow > lines[k].from && !(asks ? arrow === lines[k].from + 1 && (isWritten(tokens[lines[k].from]) || (tokens[lines[k].from].kind === 'ident' && settledName(tokens, lines[k].from, fn))) : settledTest(tokens, lines[k].from, arrow, fn))) return -1
        if (k === last) from = arrow + 1
      }
    } else {
      // this branch's test, and every branch's before it
      for (let k = up; ; k -= 1) {
        if (k < 0) return -1
        if (lines[k].deep !== lines[up].deep) continue
        const h = headAt(k)
        const isElse = String(tokens[h].value) === 'else'
        const test = isElse && String((tokens[h + 1] || {}).value) === 'if' ? h + 2 : h + 1
        if (!isElse && String(tokens[h].value) !== 'if') return -1
        if (!(isElse && test === h + 1) && !settledTest(tokens, test, endOf(k), fn)) return -1
        if (!isElse) break
      }
    }
    n = up
  }
  return from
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
function alwaysReached(tokens, start, at, version, settled = null) {
  let depth = 0
  let past = false   // an earlier argument of the bracket being read
  for (let i = at - 1; i >= start; i -= 1) {
    const t = tokens[i]
    if (isPunct(t, ')') || isPunct(t, ']')) { depth += 1; continue }
    if (isPunct(t, '(') || isPunct(t, '[')) { if (depth) depth -= 1; else past = false; continue }
    if (depth) continue
    if (isPunct(t, ',')) past = true
    // (engine 154: before v6 both sides of an `and` / `or` run on every bar, `hist-check-630`, `-631` and `-633`; v6 leaves the right one out, `-632`)
    else if (!past && version >= 6 && ['and', 'or'].includes(String(t.value))) return false
    else if (!past && !armsRunEveryBar(version) && (isPunct(t, '?') || isPunct(t, ':'))) {
      // (an arm the settings choose: `on ? ta.sar(…) : na`)
      let ask = i
      for (let deep = 0, more = isPunct(t, ':') ? 1 : 0; more && ask > start;) {
        ask -= 1
        if (isPunct(tokens[ask], ')') || isPunct(tokens[ask], ']')) deep += 1
        else if (isPunct(tokens[ask], '(') || isPunct(tokens[ask], '[')) deep -= 1
        else if (deep === 0 && isPunct(tokens[ask], ':')) more += 1
        else if (deep === 0 && isPunct(tokens[ask], '?')) more -= 1
      }
      let from = ask
      for (let deep = 0; from > start; from -= 1) {
        const w = tokens[from - 1]
        if (isPunct(w, ')') || isPunct(w, ']')) deep += 1
        else if (isPunct(w, '(') || isPunct(w, '[')) { if (deep === 0) break; deep -= 1 }
        else if (deep === 0 && [',', '=', ':=', '=>', '?', ':'].some((v) => isPunct(w, v))) break
      }
      if (!settled || !isPunct(tokens[ask], '?') || !settled(from, ask)) return false
      i = from
    }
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
  const settled = (from, to) => settledTest(tokens, from, to, fn)
  const place = settledPlace(tokens, indents, fn.arrow + 1, at, fn)
  if (place >= 0) { if (!alwaysReached(tokens, place, at, version, settled)) return false; return everyCallRuns(tokens, indents, fn, at, version) }
  // (a deeper line is a block's, whose head is then among the words before it, or a wrapped one's)
  const own = tokens.slice(simpleHead(tokens, fn, line, before) ? line + 1 : line, at)
  if (own.some((t) => BLOCK_HEADS.has(String(t.value)) || isPunct(t, '=>'))) return false
  if (!alwaysReached(tokens, line, at, version, settled)) return false
  return everyCallRuns(tokens, indents, fn, at, version)
}
/** Does every call of `fn`, whose body holds token `at`, run on every bar? */
function everyCallRuns(tokens, indents, fn, at, version) {
  const calls = tokens.flatMap((t, i) => (i !== fn.start && t.kind === 'ident' && String(t.value) === fn.name && isPunct(tokens[i + 1], '(') ? [i] : []))
  // ⛔ a call spelled as a method (`x.f(…)`), and one above the definition or a second definition (an overload), are not read
  return calls.every((i) => i > at && !tokens[i].member && !isPunct(tokens[i - 1], '.') && !definesHere(tokens, i)
    && runsEveryBar(tokens, indents, statementStart(tokens, indents, i, indents.length), i, version))
}
/** The index of the top-level statement's first token that holds token `at`: at the margin, opening its line, in no bracket (an `else` there
 *  belongs to the `if` above it). */
function statementStart(tokens, indents, at, lines) {
  let start = 0
  let depth = 0
  for (let i = 0; i <= at; i += 1) {
    const t = tokens[i]
    const opens = i === 0 || tokens[i - 1].line !== t.line
    if (opens && depth === 0 && t.line <= lines && !(indents[t.line - 1] > 0) && String(t.value) !== 'else' && !isPunct(t, ')') && !isPunct(t, ']')) start = i
    if (isPunct(t, '(') || isPunct(t, '[')) depth += 1
    else if (isPunct(t, ')') || isPunct(t, ']')) depth = Math.max(0, depth - 1)
  }
  return start
}

/** ⭐ ENGINE 154 — what a member is told of a script that draws random numbers with no seed (`RANDOM`): no two loads of it look alike on
 *  TradingView, so ours cannot look like either. A seed of 0, written or a setting's own value, is no seed there. */
export function randomNotesFor(source, { lexPine }) {
  let tokens
  try { ({ tokens } = lexPine(String(source || ''))) } catch { return [] }
  const none = (i) => {
    const seed = tokens.findIndex((t, k) => k > i && k < closeOf(tokens, i + 1) && String(t.value) === 'seed' && isPunct(tokens[k + 1], '='))
    const given = seed > 0 ? { from: seed + 2 } : argsGiven(tokens, i) >= 3 ? argAt(tokens, i + 1, 2) : null
    const t = given && tokens[given.from]
    if (!t) return true
    const end = tokens[given.from + 1]
    if (!(isPunct(end, ')') || isPunct(end, ','))) return false
    if (t.kind === 'number') return Number(t.value) === 0
    return tokens.some((d, k) => d.kind === 'ident' && String(d.value) === String(t.value) && isPunct(tokens[k + 1], '=')
      && /^input(\.int)?$/.test(String((tokens[k + 2] || {}).value)) && isPunct(tokens[k + 3], '(') && tokens[k + 4].kind === 'number' && Number(tokens[k + 4].value) === 0)
  }
  if (!tokens.some((t, i) => t.kind === 'ident' && String(t.value) === 'math.random' && isPunct(tokens[i + 1], '(') && none(i))) return []
  return [{ name: 'math.random',
    note: 'This script draws random numbers and gives them no seed, so TradingView draws different ones every time the script loads. '
      + 'Here they are the same on every load, and this picture will differ from any one of TradingView\'s. A script that gives a seed '
      + '(`math.random(0, 1, 7)`) gets the very numbers TradingView draws.' }]
}
/** The index of the bracket that closes the one at token `open`. */
function closeOf(tokens, open) {
  let depth = 0
  for (let i = open; i < tokens.length; i += 1) {
    if (isPunct(tokens[i], '(') || isPunct(tokens[i], '[')) depth += 1
    else if ((isPunct(tokens[i], ')') || isPunct(tokens[i], ']')) && (depth -= 1) === 0) return i
  }
  return tokens.length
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

/** Is the name at token `at` being defined here: `name(…) =>`? (A `=>` that opens the next line is a `switch`'s last arm.) */
function definesHere(tokens, at) {
  let depth = 0
  for (let i = at + 1; i < tokens.length; i += 1) {
    if (isPunct(tokens[i], '(')) depth += 1
    else if (isPunct(tokens[i], ')') && (depth -= 1) === 0) return isPunct(tokens[i + 1], '=>') && tokens[i + 1].line === tokens[i].line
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
  let at0 = tokens.flatMap((t, i) => (t.kind === 'ident' && !t.lib && !t.member && Object.hasOwn(held, String(t.value))
    && isPunct(tokens[i + 1], '(') && entryAt(i) !== null ? [i] : []))
  // (a script's own `sar(a, b, c) => …` is the function its calls name: it is left alone)
  if (at0.some((i) => definesHere(tokens, i))) return lexed
  // ⛔ ONE CALL THAT MAY NOT RUN ON EVERY BAR LEAVES THEM ALL, and the script refuses by name at `ta.sar`, as before
  if (!at0.every((i) => entryAt(i).anywhere || runsEveryBar(tokens, indents, statementStart(tokens, indents, i, base0), i, version))) at0 = at0.filter((i) => entryAt(i).anywhere)
  if (!at0.length) return lexed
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
