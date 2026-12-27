// app/src/components/chart/engine/ast/pineSpelling.js
//
// ⭐⭐⭐ SMALL BUILT-INS — AN OLDER OR LONGER SPELLING OF SOMETHING THIS ENGINE ALREADY READS.
//
// Read once, on the script's tokens, before any lane sees them, so every lane reads the one form it knows. Each row is a
// rename TradingView writes down itself (its migration guides to v4 and v5) or one name for one value of the reference:
//
//   to v4: `color(c, transp)` is `color.new`; `interval` is `timeframe.multiplier`
//   to v5: `offset(x, n)` is `x[n]`; `max` / `min` / `round(x, n)` / `round_to_mintick` / `tonumber` are `math.` / `str.` ones
//   any  : `fill(a, b)` with no colour is painted in the version's own default (`hist-check-80` / `81` / `82`)
//   any  : `ta.pivothigh(source = x, leftbars = l, rightbars = r)`, in any order, is `ta.pivothigh(x, l, r)` (`hist-check-106`)
//   any  : `second` and `weekofyear` are the fields of the bar's own `time`; `math.round(number = …, precision = …)`
//
// ⛔ BOUNDED BY THE VERSION the script states: a v5 script writing `offset(…)` is not writing Pine.
// ⛔ A NAME THE SCRIPT DECLARES IS ITS OWN, whatever it is spelled like.
// ⛔ `max(a, b)` and `round(x)` were read already and keep their tree: only the arity that was refused is spelled anew.

import { ownNamesForShadows } from './pineShadows.js'
import { canonicalZone } from '../runtime/clockFns.js'

const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
const isI = (t, v) => !!t && t.kind === 'ident' && t.value === v
const ASSIGNS = new Set(['=', ':=', '+=', '-=', '*=', '/=', '%='])
const OPEN = new Set(['(', '[']); const CLOSE = new Set([')', ']'])

/** Calls whose arguments are read in the reference's order when the script names them in that order. */
const PARAMS = {
  'math.round': ['number', 'precision'],
  'runtime.error': ['message'],
  'str.format_time': ['time', 'format', 'timezone'],
}
const V4_CALLS = { max: 'math.max', min: 'math.min', round: 'math.round', round_to_mintick: 'math.round_to_mintick', tonumber: 'str.tonumber' }
const LEAST = { max: 3, min: 3, round: 2 } // the arity below which the bare name was read already
/** ⭐⭐ THE COLOUR OF A FILL THAT NAMES NONE, by version (`study.filledAreaDefaults`: `hist-check-80` v6, `81` v4, `82` v2; v5, v3
 *  and v1 read on the page). Its transparency is the one a fill with an opaque colour has in that version already: none from
 *  v5, 90 before it, and `transp =` replaces the 90. */
const FILL_COLOUR = { 1: '#3BB3E4', 2: '#3BB3E4', 3: '#3BB3E4', 4: '#2196F3', 5: '#2962ff', 6: '#2962ff' }
/** Arguments after which a fill is no plain one: a colour is there, or it is a gradient. */
const FILL_PAINTS = new Set(['color', 'top_value', 'bottom_value', 'top_color', 'bottom_color'])
const FIELDS = new Set(['second', 'weekofyear'])
const DAYS = new Set(['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'])
const WORDS = new Set([...Object.keys(V4_CALLS), ...Object.keys(PARAMS), ...FIELDS, ...DAYS, 'offset', 'color', 'interval', 'isdwm', 'fill', 'bid', 'ask'])
/** ⭐⭐ (engine 155) THE BID AND THE ASK (v6) ARE THERE ON A CHART OF TICKS ONLY. Every bar of ours is a time of day or longer, and there both are
 *  missing: on 694 of 694 daily bars, in a week, and of 60 minutes (`hist-check-634` a1-b2, `hist-check-576` A9). So the word is `float(na)`. */
const QUOTES = new Set(['bid', 'ask'])
const BEFORE_VALUE = new Set(['and', 'or', 'not', 'if', 'while', 'in', 'to', 'by', 'switch'])

/** The arguments of the call whose `(` is at `at`: `{close, args: [[from, to), …]}`, or null when it does not close. */
export function argsOf(toks, at) {
  let depth = 0
  let from = at + 1
  const args = []
  for (let j = at; j < toks.length; j += 1) {
    const t = toks[j]
    if (t.kind !== 'punct') continue
    if (OPEN.has(t.value)) depth += 1
    else if (CLOSE.has(t.value)) {
      depth -= 1
      if (depth === 0) {
        if (j > from) args.push([from, j])
        return { close: j, args }
      }
    } else if (t.value === ',' && depth === 1) { args.push([from, j]); from = j + 1 }
  }
  return null
}

/** The names among `WORDS` the script gives a meaning of its own: a function (`max(a, b, c) =>`), a parameter, a value. */
function declaredWords(toks) {
  const own = new Set()
  let depth = 0
  const watched = (t) => WORDS.has(t.value) || t.value === 'time'
  toks.forEach((t, k) => {
    if (t.kind === 'punct') {
      if (OPEN.has(t.value)) depth += 1
      else if (CLOSE.has(t.value)) depth -= 1
      return
    }
    if (t.kind !== 'ident') return
    const next = toks[k + 1]
    // (`float bid`, a field of a record or a parameter: a word before it on its line is its type)
    const typed = toks[k - 1]
    if (QUOTES.has(t.value) && typed && typed.line === t.line && (typed.kind === 'ident' ? !BEFORE_VALUE.has(typed.value) : isP(typed, '>') && isI(toks[k - 3], 'array'))) own.add(t.value)
    if (isP(next, '(')) {
      const call = argsOf(toks, k + 1)
      if (call && isP(toks[call.close + 1], '=>')) {
        own.add(t.value)
        for (let j = k + 2; j < call.close; j += 1) if (toks[j].kind === 'ident') own.add(toks[j].value)
      }
    } else if (!watched(t)) return
    else if (depth === 0 && next && next.kind === 'punct' && ASSIGNS.has(next.value)) own.add(t.value)
    else if (isI(toks[k - 1], 'for')) own.add(t.value)
    else if (depth === 1) { // `[max, min] = f()` and `for [i, max] in a`
      let j = k
      while (j < toks.length && !isP(toks[j], ']') && (toks[j].kind === 'ident' || isP(toks[j], ','))) j += 1
      if (isP(toks[j], ']') && (isP(toks[j + 1], '=') || isI(toks[j + 1], 'in'))) own.add(t.value)
    }
  })
  return own
}

/** ⭐ A FUNCTION WRITTEN TWICE WITH A DIFFERENT NUMBER OF PARAMETERS IS TWO FUNCTIONS (Pine's overloads): each definition after
 *  the first, and the calls that hand it as many arguments, take a name of their own. ⛔ Only where the count alone decides: no
 *  method, no default, no named argument, no two definitions of one count (those are told apart by type). */
function overloadsByCount(tokens) {
  const defs = new Map()
  tokens.forEach((t, k) => {
    if (t.kind !== 'ident' || !isP(tokens[k + 1], '(')) return
    // (⚰️ engine 155: a definition starts its line. An arm's call with the default arm under it, `up => array.from(a, b)` / `=> …`, is none)
    const before = tokens[k - 1]
    if (before && before.line === t.line && !isI(before, 'export') && !isI(before, 'method')) return
    const call = argsOf(tokens, k + 1)
    if (!call || !isP(tokens[call.close + 1], '=>')) return
    if (!defs.has(t.value)) defs.set(t.value, [])
    const plain = !isI(tokens[k - 1], 'method') && !tokens.slice(k + 1, call.close).some((x) => isP(x, '='))
    defs.get(t.value).push(plain ? call.args.length : -1)
  })
  const many = new Map([...defs].filter(([, n]) => n.length > 1 && !n.includes(-1) && new Set(n).size === n.length))
  if (!many.size) return tokens
  return tokens.map((t, k) => {
    const counts = t.kind === 'ident' && isP(tokens[k + 1], '(') ? many.get(t.value) : null
    if (!counts) return t
    const n = argsOf(tokens, k + 1)
    const at = n ? counts.indexOf(n.args.length) : -1
    return at > 0 ? { ...t, value: `${t.value}__${n.args.length}`, overloadOf: t.value } : t
  })
}

const PIVOTS = new Set(['pivothigh', 'pivotlow'])
const PIVOT_NAMES = ['source', 'leftbars', 'rightbars']
/** ⭐ A pivot whose arguments are named, written in the reference's order: `(source, leftbars, rightbars)`, or the two counts.
 *  Tokens as they came where a name is not one of these, is given twice, comes before one without a name, or is left out. */
function pivotsInOrder(tokens, version) {
  let out = tokens
  for (let k = 0; k < out.length; k += 1) {
    const t = out[k]
    const bare = t.kind === 'ident' ? String(t.value).replace(/^ta\./, '') : ''
    if (!PIVOTS.has(bare) || !isP(out[k + 1], '(') || isP(out[k - 1], '.')) continue
    if (bare === t.value && (!(version <= 4) || out.some((x, j) => x.value === bare && isP(out[j + 1], '(') && isP(out[(argsOf(out, j + 1) || {}).close + 1], '=>')))) continue
    const call = argsOf(out, k + 1)
    if (!call) continue
    const nameOf = ([a]) => (out[a].kind === 'ident' && isP(out[a + 1], '=') ? out[a].value : null)
    const first = call.args.findIndex((a) => nameOf(a) !== null)
    if (first < 0 || call.args.slice(first).some((a) => nameOf(a) === null)) continue
    const names = call.args.length === 2 && !call.args.some((a) => nameOf(a) === 'source') ? PIVOT_NAMES.slice(1) : PIVOT_NAMES
    const slots = new Array(names.length).fill(null)
    call.args.forEach((a, i) => {
      const at = nameOf(a) === null ? i : names.indexOf(nameOf(a))
      if (at >= 0 && slots[at] === null) slots[at] = out.slice(nameOf(a) === null ? a[0] : a[0] + 2, a[1])
    })
    if (call.args.length !== names.length || slots.some((s) => !s || !s.length)) continue
    const comma = { ...out[k + 1], value: ',' }
    out = [...out.slice(0, k + 2), ...slots.flatMap((s, i) => (i ? [comma, ...s] : s)), ...out.slice(call.close)]
  }
  return out
}

const EDGES = new Set(['plot', 'hline'])
const EDGE_NAMES = { plot1: 0, hline1: 0, plot2: 1, hline2: 1 }
/** ⭐ `fill(plot(a, "Up"), plot(b, "Dn"), color = c)` on a line of its own, with the lines it fills between written in front of it
 *  (`up = plot(a, "Up"), dn = plot(b, "Dn"), fill(up, dn, color = c)`), and `fill(plot1 = up, plot2 = dn, …)` with the two in
 *  their places: the statement the two lanes read. ⚰️ Inside the call the two plots and the fill were left out, and under a
 *  name the fill was, and nothing said so. */
function linesBeforeFill(tokens) {
  if (!tokens.some((t, k) => isI(t, 'fill') && isP(tokens[k + 1], '('))) return tokens
  const defines = (word) => tokens.some((t, k) => isI(t, word) && isP(tokens[k + 1], '(') && isP(tokens[(argsOf(tokens, k + 1) || {}).close + 1], '=>'))
  if (defines('fill')) return tokens
  const words = new Set([...EDGES].filter((w) => !defines(w)))
  const boundTo = new Map()     // `h = hline(30)`: which of the two a name holds
  for (const word of words) tokens.forEach((t, k) => { if (isI(t, word) && isP(tokens[k + 1], '(') && isP(tokens[k - 1], '=') && tokens[k - 2]) boundTo.set(tokens[k - 2].value, word) })
  let depth = 0
  let made = 0
  let any = false
  const out = []
  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k]
    const starts = depth === 0 && isI(t, 'fill') && isP(tokens[k + 1], '(')
      && (k === 0 || tokens[k - 1].line < t.line || isP(tokens[k - 1], ','))
    const call = starts ? argsOf(tokens, k + 1) : null
    const nameOf = ([a]) => (tokens[a].kind === 'ident' && isP(tokens[a + 1], '=') ? tokens[a].value : null)
    const edges = call ? call.args.slice(0, 2) : []
    const named = edges.length === 2 && edges.some((a) => nameOf(a) !== null)
    const isLine = ([a, to]) => tokens[a].kind === 'ident' && words.has(tokens[a].value) && isP(tokens[a + 1], '(') && (argsOf(tokens, a + 1) || {}).close === to - 1
    const values = edges.map((a) => (nameOf(a) === null ? a : [a[0] + 2, a[1]]))
    // a plot beside an hline does not compile on TradingView (the Manual, *Fills*): the call stays as it came, and is refused
    const kindOf = ([a, to]) => (isLine([a, to]) ? tokens[a].value : to - a === 1 ? boundTo.get(tokens[a].value) : undefined)
    const kinds = values.map(kindOf)
    const mixed = values.some(isLine) && kinds[0] !== undefined && kinds[1] !== undefined && kinds[0] !== kinds[1]
    if (edges.length < 2 || mixed || (named && edges.some((a, i) => EDGE_NAMES[nameOf(a)] !== i)) || (!named && !values.some(isLine))) {
      if (t.kind === 'punct') depth += OPEN.has(t.value) ? 1 : CLOSE.has(t.value) ? -1 : 0
      out.push(t)
      continue
    }
    any = true
    const at = (kind, value) => ({ ...t, kind, value })
    // (a line wrapped inside the call is one line once its plots stand in front of it)
    const line = (a, b) => tokens.slice(a, b).map((x) => (x.line === t.line ? x : { ...x, line: t.line }))
    const rest = values.map((a) => {
      if (!isLine(a)) return line(a[0], a[1])
      const name = at('ident', `edge${made += 1} of fill`)
      out.push(name, at('punct', '='), ...line(a[0], a[1]), at('punct', ','))
      return [name]
    })
    out.push(t, tokens[k + 1], ...rest[0], at('punct', ','), ...rest[1], ...line(edges[1][1], call.close + 1))
    k = call.close
  }
  return any ? out : tokens
}

/** `tokens` with the spellings above in the form the lanes read; the same array when there is none. A new array keeps the one it
 *  was read from as `written`: the script's identity (`scriptKey`, where a member's saved settings are) is what was typed. */
export function pineSpellingTokens(written, version, v1Declared = false) {
  const tokens = ownNamesForShadows(zoneForSession(respelled(written, version, v1Declared)), version)
  if (tokens !== written) Object.defineProperty(tokens, 'written', { value: written, enumerable: false })
  return tokens
}

/** ⭐⭐ (engine 157) A ZONE WRITTEN WHERE THE SESSION GOES (`time("D", "America/New_York")`) IS NOT READ: the answer is `time("D")`, on every chart
 *  (`hist-check-685` p1 to p4 and p11, `-687`). The argument is left out, and the zone that may follow it. */
const isZone = (s) => typeof s === 'string' && s.includes('/') && canonicalZone(s) !== null
function zoneForSession(tokens) {
  const drop = new Set()
  tokens.forEach((t, k) => {
    if (t.kind !== 'ident' || (t.value !== 'time' && t.value !== 'time_close') || !isP(tokens[k + 1], '(')) return
    const call = argsOf(tokens, k + 1)
    if (!call || call.args.length < 2 || call.args.length > 3 || isP(tokens[call.close + 1], '=>')) return
    const text = (a) => a && (a[1] - a[0] === 1 && tokens[a[0]].kind === 'string' ? tokens[a[0]].value : null)
    if (!isZone(text(call.args[1])) || (call.args[2] && text(call.args[2]) === null)) return
    for (let j = call.args[0][1]; j < call.close; j += 1) drop.add(j)
  })
  return drop.size ? tokens.filter((_, k) => !drop.has(k)) : tokens
}

/** ⭐⭐ (engine 155) AN ARM OF A `switch` FOR A CHART OF TICKS IS NOT THERE: no bar of ours is made of ticks, so `timeframe.isticks => …` is never the arm taken,
 *  and what stands in it never runs (`hist-check-634` c2 and d1; `TradingView/ta/12` tests each new bar by such an arm, one that asks for other bars).
 *  ⛔ Only an arm written whole on its line, with another arm of the same `switch` right below it. And `if timeframe.isticks` with an `else`: what the
 *  `else` holds is what runs, on every bar (`if true`); with an `else if`, that is the first question asked. */
function withoutTickArms(tokens) {
  const drop = new Set()
  const put = new Map()
  tokens.forEach((t, k) => {
    if (!isI(t, 'if') || !isI(tokens[k + 1], 'timeframe.isticks') || !tokens[k + 2] || tokens[k + 2].line === t.line || (k > 0 && tokens[k - 1].line === t.line)) return
    let end = k + 2
    while (end < tokens.length && tokens[end].column > t.column) end += 1
    if (end === k + 2 || !isI(tokens[end], 'else') || tokens[end].column !== t.column) return
    for (let j = k; j < end; j += 1) drop.add(j)
    if (isI(tokens[end + 1], 'if') && tokens[end + 1].line === tokens[end].line) drop.add(end)
    else put.set(end, [{ ...tokens[end], value: 'if' }, { ...tokens[end], value: 'true' }])
  })
  tokens.forEach((t, k) => {
    if (!isI(t, 'timeframe.isticks') || !isP(tokens[k + 1], '=>') || (k > 0 && tokens[k - 1].line === t.line)) return
    let end = k + 2
    while (end < tokens.length && tokens[end].line === t.line) end += 1
    if (end === k + 2 || !tokens[end] || tokens[end].line === t.line || tokens[end].column !== t.column) return
    for (let j = k; j < end; j += 1) drop.add(j)
  })
  return drop.size ? tokens.flatMap((t, k) => (drop.has(k) ? [] : put.get(k) || [t])) : tokens
}

function respelled(written, version, v1Declared) {
  const tokens = pivotsInOrder(linesBeforeFill(overloadsByCount(withoutTickArms(written))), version === null || version === undefined ? (v1Declared ? 1 : NaN) : Number(version))
  // (v1-v3 read the days by a bare name: `sunday` is `dayofweek.sunday` from v4, the migration guide)
  const v = version === null || version === undefined ? (v1Declared ? 1 : null) : Number(version)
  if (!tokens.some((t) => t.kind === 'ident' && WORDS.has(t.value))) return tokens
  const own = declaredWords(tokens)
  const drop = new Set()
  const put = new Map()
  const as = (t, value, kind = 'punct') => ({ ...t, kind, value })
  let any = false
  /** `[n]` written after a field is put on the time it reads (`weekofyear(time)[1]` is `weekofyear(time[1])`): the tokens of
   *  the bracket at `at`, taken out of their place, or none. */
  const pastAt = (at) => {
    if (!isP(tokens[at], '[')) return []
    const b = argsOf(tokens, at)
    if (!b) return []
    for (let j = at; j <= b.close; j += 1) drop.add(j)
    return tokens.slice(at, b.close + 1)
  }
  tokens.forEach((t, k) => {
    if (t.kind !== 'ident' || !WORDS.has(t.value) || own.has(t.value) || isP(tokens[k - 1], '.') || drop.has(k)) return
    const next = tokens[k + 1]
    if (!isP(next, '(')) {
      if (v === null) return
      if (isP(next, '=')) return // a named argument
      if (QUOTES.has(t.value)) {
        if (v < 6) return
        put.set(k, [as(t, 'float', 'ident'), as(t, '('), as(t, 'na', 'ident'), as(t, ')')])
        any = true
        return
      }
      if (FIELDS.has(t.value) && !own.has('time')) put.set(k, [t, as(t, '('), as(t, 'time', 'ident'), ...pastAt(k + 1), as(t, ')')])
      else if (DAYS.has(t.value) && v <= 3) put.set(k, [as(t, `dayofweek.${t.value}`, 'ident')])
      else if (t.value === 'interval' && v <= 3) put.set(k, [as(t, 'timeframe.multiplier', 'ident')])
      // (engine 154: `hist-check-628` a1)
      else if (t.value === 'isdwm' && v <= 3) put.set(k, [as(t, 'timeframe.isdwm', 'ident')])
      else return
      any = true
      return
    }
    const call = argsOf(tokens, k + 1)
    if (!call) return
    const named = ([a]) => tokens[a].kind === 'ident' && isP(tokens[a + 1], '=')
    if (t.value === 'fill') {
      // (a script with no version line is v1)
      const colour = FILL_COLOUR[v === null ? 1 : v]
      if (!colour || isP(tokens[call.close + 1], '=>') || call.args.filter((a) => !named(a)).length > 2) return
      if (call.args.some((a) => named(a) && FILL_PAINTS.has(tokens[a[0]].value))) return
      const end = tokens[call.close]
      put.set(call.close, [as(end, ','), as(end, 'color', 'ident'), as(end, '='), as(end, colour, 'colour'), end])
      any = true
      return
    }
    if (v === null) return
    if (FIELDS.has(t.value) && call.args.length && isP(tokens[call.close + 1], '[')) {
      const [from, to] = call.args[0]
      const past = pastAt(call.close + 1)
      put.set(from, [as(tokens[from], '('), tokens[from], ...(from === to - 1 ? [as(tokens[from], ')'), ...past] : [])])
      if (from !== to - 1) put.set(to - 1, [tokens[to - 1], as(tokens[from], ')'), ...past])
      any = true
      return
    }
    let name = t.value
    if (v === 4 && Object.hasOwn(V4_CALLS, name) && call.args.length >= (LEAST[name] || 1)) {
      name = V4_CALLS[name]
      if (!call.args.some(named) || Object.hasOwn(PARAMS, name)) { put.set(k, [as(t, name, 'ident')]); any = true } else return
    }
    if (Object.hasOwn(PARAMS, name)) {
      if (!call.args.some(named) || !call.args.every((a, i) => !named(a) || tokens[a[0]].value === PARAMS[name][i])) return
      for (const a of call.args) if (named(a)) { drop.add(a[0]); drop.add(a[0] + 1) }
      any = true
    } else if (name === 'color' && v <= 3 && call.args.length === 2 && !call.args.some(named)) {
      put.set(k, [as(t, 'color.new', 'ident')]); any = true
    } else if (name === 'offset' && v <= 4 && call.args.length === 2 && !call.args.some(named)) {
      const comma = call.args[0][1]
      drop.add(k)
      put.set(comma, [as(tokens[comma], ')'), as(tokens[comma], '[')])
      put.set(call.close, [as(tokens[call.close], ']')])
      any = true
    }
  })
  if (!any) return tokens
  return tokens.flatMap((t, k) => (drop.has(k) ? [] : put.get(k) || [t]))
}
