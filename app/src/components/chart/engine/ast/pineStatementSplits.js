// app/src/components/chart/engine/ast/pineStatementSplits.js
//
// ⭐⭐ ENGINE 154 — A LINE WRITTEN AS THE TWO IT STANDS FOR, before anything is lowered.
//
//   `kept.push(up ? line.new(…) : na)`  →  `made = up ? line.new(…) : na`, then `kept.push(made)`
//       a drawing made in one arm is served where it is the whole value of a name (`hist-check-108`); the push of one is that name
//       pushed. READ: `hist-check-620` a1, a2: the list grows on every pass and the line is made only where the arm is taken.
//   `c.d := switch …`  →  `given = switch …`, then `c.d := given` (⭐ ENGINE 159; an `if` chain alike, its `else` lines with it)
//   `T[] x = na`  →  `array<T> x = na`
//   `r = switch i` / `0 => m.a := 1`, where nothing below reads `r`  →  `switch i` / `0 => m.a := 1`: the arms are run for what they write
//   `o := up ? Zone.new(edge = line.new(…), top = high) : o`  →  `if up` / `o := Zone.new(…)`: the drawing is made where the arm is taken
//   a list of values that ends a block nothing reads (`if na(x)` / `[na, na]`, with lines below it) is left out; and a function that ends in a
//   loop handing back several (`for …` / `[sum, i]`) keeps them in names of its own, as the loop's last finished pass leaves them
// ⛔ `[a, b] = [x, y]` is no Pine: TradingView answers "Syntax error at input '['" (read on 2026-12-25), so nothing is written for it.

const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
const OPEN = new Set(['(', '['])
const SHUT = new Set([')', ']'])
const DRAWS = /^(line|label|box|linefill|polyline|table)\.new$/
const ADDS = /^(?:array\.(?:push|unshift)|\w+(?:\.\w+)*\.(?:push|unshift))$/

/** The pieces of `toks[from..to)` between its own commas. */
function pieces(toks, from, to) {
  const out = [[]]
  let depth = 0
  for (let i = from; i < to; i += 1) {
    const t = toks[i]
    if (t.kind === 'punct' && OPEN.has(t.value)) depth += 1
    if (t.kind === 'punct' && SHUT.has(t.value)) depth -= 1
    if (depth < 0) return null
    if (depth === 0 && isP(t, ',')) out.push([])
    else out[out.length - 1].push(t)
  }
  return depth === 0 && out.every((p) => p.length) ? out : null
}

function pushOfAnArm(h, name) {
  if (h.length < 6 || h[0].kind !== 'ident' || !ADDS.test(String(h[0].value)) || !isP(h[1], '(') || !isP(h[h.length - 1], ')')) return null
  const args = pieces(h, 2, h.length - 1)
  const last = args && args[args.length - 1]
  if (!last || args.length !== (/^array\./.test(h[0].value) ? 2 : 1)) return null
  let depth = 0
  const choice = last.some((t) => {
    if (t.kind === 'punct' && OPEN.has(t.value)) depth += 1
    if (t.kind === 'punct' && SHUT.has(t.value)) depth -= 1
    return depth === 0 && isP(t, '?')
  })
  if (!choice || !last.some((t, i) => t.kind === 'ident' && DRAWS.test(t.value) && isP(last[i + 1], '('))) return null
  const made = { ...last[0], kind: 'ident', value: name }
  return [[made, { ...last[0], kind: 'punct', value: '=' }, ...last], [...h.slice(0, h.length - 1 - last.length), made, h[h.length - 1]]]
}

const GROUPS_AFTER = new Set(['and', 'or', 'not'])
const word = (t) => (t && t.kind === 'ident' ? String(t.value) : null)
const isField = (t) => /^\w+(\.\w+)+$/.test(word(t) || '')
const CHAIN = new Set(['else'])

/** `path := switch …` / `path := if …`, and how many lines below belong to the chain. */
function fieldOfABlock(list, i, name) {
  const h = list[i].header || []
  if (!isField(h[0]) || !isP(h[1], ':=') || !['switch', 'if'].includes(word(h[2])) || !(list[i].sub || []).length) return null
  let n = 1
  if (word(h[2]) === 'if') while (list[i + n] && CHAIN.has(word((list[i + n].header || [])[0]))) n += 1
  const made = { ...h[0], value: name }
  return { n, lines: [{ ...list[i], header: [made, { ...h[1], value: '=' }, ...h.slice(2)] }, ...list.slice(i + 1, i + n),
    { ...list[i], header: [h[0], h[1], made], sub: [] }] }
}

const names = (list, name) => (list || []).some((st) => (st.header || []).some((t) => word(t) !== null && word(t).split('.')[0] === name) || names(st.sub, name))
/** The line a block ends in, its last comma-joined part. */
function endOf(st) {
  const sub = st.sub || []
  if (sub.length) return endOf(sub[sub.length - 1])
  const h = st.header || []
  const from = h.findIndex((t) => isP(t, '=>')) + 1
  return (pieces(h, from, h.length) || [h]).pop()
}
/** `r = switch …`, an arm of it ending in a write to a field, and `r` read by no line below. */
function unreadSwitch(list, i) {
  const h = list[i].header || []
  if (word(h[0]) === null || isField(h[0]) || !isP(h[1], '=') || word(h[2]) !== 'switch') return null
  if (!(list[i].sub || []).some((arm) => { const e = endOf(arm); return isField(e[0]) && isP(e[1], ':=') })) return null
  return names(list.slice(i + 1), word(h[0])) || names(list[i].sub, word(h[0])) ? null : { ...list[i], header: h.slice(2) }
}

/** `T[] x = na` said as `array<T> x = na`, the way a list's own type is read. */
function listNotMadeYet(st) {
  const h = st.header || []
  if (h.length !== 6 || word(h[0]) === null || !isP(h[1], '[') || !isP(h[2], ']') || word(h[3]) === null || !isP(h[4], '=') || word(h[5]) !== 'na') return st
  return { ...st, header: [{ ...h[0], value: 'array', typeArgs: [String(h[0].value)] }, ...h.slice(3)] }
}

/** `c ? a : b` at the top of `toks`: its three parts, or null. */
function choiceOf(toks) {
  let depth = 0
  let ask = -1
  let nested = 0
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i]
    if (t.kind !== 'punct') continue
    if (OPEN.has(t.value)) depth += 1
    else if (SHUT.has(t.value)) depth -= 1
    else if (depth === 0 && t.value === '?') { if (ask < 0) ask = i; else nested += 1 }
    else if (depth === 0 && t.value === ':' && ask >= 0) { if (nested === 0) return [toks.slice(0, ask), toks.slice(ask + 1, i), toks.slice(i + 1)]; nested -= 1 }
  }
  return null
}
/** Is a drawing made inside a call that is not the drawing's own (`Zone.new(edge = line.new(…))`)? */
const drawsInside = (toks) => {
  const calls = [] // each open bracket: is it a call's? (`(high > low ? label.new(…) : na)` only groups)
  return toks.some((t, i) => {
    if (t.kind === 'punct' && OPEN.has(t.value)) calls.push(t.value === '(' && word(toks[i - 1]) !== null && !GROUPS_AFTER.has(word(toks[i - 1])))
    else if (t.kind === 'punct' && SHUT.has(t.value)) calls.pop()
    return word(t) !== null && DRAWS.test(word(t)) && isP(toks[i + 1], '(') && calls.includes(true)
  })
}
/** `x := c ? a : b` with such an arm, as the `if` it is: the lines, or null. */
function ifOfAChoice(st) {
  const h = st.header || []
  if ((st.sub || []).length || word(h[0]) === null) return null
  const at = (value) => ({ ...h[0], value })
  if (isP(h[1], '=') && !isField(h[0])) {
    const two = choiceOf(h.slice(2))
    return two && (drawsInside(two[1]) || drawsInside(two[2])) && !choiceOf(two[2]) && !choiceOf(two[1])
      ? [{ ...st, header: [h[0], h[1], at('if'), ...two[0]], sub: [{ ...st, header: two[1], sub: [] }] }, { ...st, header: [at('else')], sub: [{ ...st, header: two[2], sub: [] }] }] : null
  }
  if (!isP(h[1], ':=')) return null
  const lines = (toks, first) => {
    const c = choiceOf(toks)
    if (!c) return toks.length === 1 && word(toks[0]) === word(h[0]) ? [] : null
    const taken = { ...st, header: [...(first ? [] : [at('else')]), at('if'), ...c[0]], sub: [{ ...st, header: [h[0], h[1], ...c[1]], sub: [] }] }
    const rest = choiceOf(c[2]) ? lines(c[2], false) : c[2].length === 1 && word(c[2][0]) === word(h[0]) ? []
      : [{ ...st, header: [at('else')], sub: [{ ...st, header: [h[0], h[1], ...c[2]], sub: [] }] }]
    return rest && [taken, ...rest]
  }
  const c = choiceOf(h.slice(2))
  return c && (drawsInside(c[1]) || drawsInside(c[2])) ? lines(h.slice(2), true) : null
}
const isDefinition = (st) => (st.header || []).some((t) => isP(t, '=>'))
const BLOCKS = new Set(['if', 'else', 'for', 'while', 'switch'])
/** `[a, b, c]` and nothing else, which calls nothing: its parts, or null. */
function valuesOnly(st) {
  const h = (st && st.header) || []
  if (h.length < 3 || (st.sub || []).length || !isP(h[0], '[') || !isP(h[h.length - 1], ']') || h.some((t) => isP(t, '('))) return null
  return pieces(h, 1, h.length - 1)
}
/** `list` with every list of values that nothing reads left out. `read`: is what the list ends in the value of something? */
function withoutUnreadValues(list, read) {
  let last = (list || []).length - 1
  while (last > 0 && CHAIN.has(word((list[last].header || [])[0]))) last -= 1
  let changed = false
  let opener = false // is what the last `if` (or `x = if`) hands back read? Its `else` is a line of its own, and answers alike
  const out = (list || []).map((st, i) => {
    const h = st.header || []
    if (!(st.sub || []).length) {
      if (i < last || (!read && i === list.length - 1)) { const v = valuesOnly(st); if (v) { changed = true; return { ...st, header: [{ ...h[0], kind: 'number', value: 0 }] } } }
      return st
    }
    if (!CHAIN.has(word(h[0]))) opener = isDefinition(st) || !BLOCKS.has(word(h[0])) || (read && i >= last)
    const sub = withoutUnreadValues(st.sub, opener)
    if (sub !== st.sub) changed = true
    return sub === st.sub ? st : { ...st, sub }
  })
  return changed ? out : list
}
const leavesPass = (list) => (list || []).some((st) => ['break', 'continue'].includes(word((st.header || [])[0])) || leavesPass(st.sub))
/** The type of a name one of these lines makes as a record or a drawing (`r = R.new(…)`), or null. */
const madeAs = (list, name) => {
  for (const st of list || []) {
    const h = st.header || []
    const m = word(h[0]) === name && isP(h[1], '=') && /^(\w+)\.new$/.exec(word(h[2]) || '')
    if (m && !['array', 'matrix', 'map'].includes(m[1])) return m[1]
  }
  return null
}
/** A function that ends in a loop handing back several values, alone or under an `if` with no `else`: the loop gives them to names, and the
 *  names are what the function hands back (missing where the `if` was not taken, or the loop finished no pass). */
function valuesOfALoop(st, seq) {
  if (!isDefinition(st)) return null
  let own = null
  let types = null
  let at = null
  const punct = (value) => ({ ...at, kind: 'punct', value })
  const given = (list) => {
    const end = list[list.length - 1]
    const of = end && word((end.header || [])[0])
    if (!end || !(end.sub || []).length) return null
    let sub = null
    if (of === 'if') sub = given(end.sub)
    else if (of === 'for' || of === 'while') {
      const over = end.sub[end.sub.length - 1]
      // (a pass that ends in an `if` not taken hands back nothing: the names are emptied above it. Not where the pass may be left inside it)
      const inIf = word((over.header || [])[0]) === 'if' && (over.sub || []).length > 0 && !leavesPass(over.sub)
      const line = inIf ? over.sub[over.sub.length - 1] : over
      const parts = valuesOnly(line)
      if (!parts || parts.length < 2) return null
      at = end.header[0]
      own = parts.map((_, k) => ({ ...at, kind: 'ident', value: `__pass_${seq}_${k}` }))
      types = parts.map((p) => (p.length === 1 ? madeAs(st.sub, word(p[0])) : null))
      const given1 = own.map((n, k) => ({ ...line, header: [n, punct(':='), ...parts[k]] }))
      const none = () => own.map((n) => ({ ...line, header: [n, punct(':='), { ...at, kind: 'ident', value: 'na' }] }))
      sub = inIf ? [...end.sub.slice(0, -1), ...none(), { ...over, sub: [...over.sub.slice(0, -1), ...given1] }] : [...end.sub.slice(0, -1), ...given1]
    }
    return sub && [...list.slice(0, -1), { ...end, sub }]
  }
  const sub = given(st.sub || [])
  if (!sub) return null
  const line = (header) => ({ header, sub: [], body: [] })
  return { ...st, sub: [...own.map((n, k) => line([...(types[k] ? [{ ...at, kind: 'ident', value: types[k] }] : []), n, punct('='), { ...at, kind: 'ident', value: 'na' }])), ...sub,
    line([punct('['), ...own.flatMap((n, k) => (k ? [punct(','), n] : [n])), punct(']')])] }
}

/** (2026-12-27) `"DEMA" => e = ta.ema(s, n), 2 * e - ta.ema(e, n)`, an arm of a `switch` that opens its line and gives a name a value: its parts, a line each. */
function armOnItsLines(st) {
  const h = st.header || []
  const to = h.findIndex((t) => isP(t, '=>'))
  if (to < 0 || (st.sub || []).length) return st
  const parts = pieces(h, to + 1, h.length)
  if (!parts || parts.length < 2 || !parts.slice(0, -1).some((p) => word(p[0]) !== null && isP(p[1], '='))) return st
  return { ...st, header: h.slice(0, to + 1), sub: parts.map((header) => ({ ...st, header, sub: [] })) }
}

/** ⭐ (2026-12-27) A function whose last line gives names to several values, `[a, b, c] = ta.macd(…)`, hands those values back (`hist-check-947`): said on a
 *  line of its own, `[a, b, c]`, which every reader of a body knows. A `_` there gets a name to be read by. So does one that ends on `var x = …` or
 *  `x += …`: `x` (b14, b17). */
function endsInItsValues(st) {
  if (!isDefinition(st) || !st.sub || !st.sub.length) return st
  const last = st.sub[st.sub.length - 1]
  const h = last.header || []
  const kept = word(h[0]) === 'var' || word(h[0]) === 'varip' ? h.findIndex((t) => isP(t, '=')) - 1 : ['+=', '-=', '*=', '/=', '%='].some((op) => isP(h[1], op)) ? 0 : -1
  if (kept >= 0 && h[kept].kind === 'ident' && !(last.sub && last.sub.length)) return { ...st, sub: [...st.sub, { ...last, header: [h[kept]] }] }
  const shut = h.findIndex((t) => isP(t, ']'))
  if (!isP(h[0], '[') || shut < 3 || !isP(h[shut + 1], '=') || (last.sub && last.sub.length)) return st
  const inside = h.slice(1, shut)
  if (!inside.every((t, i) => (i % 2 ? isP(t, ',') : t.kind === 'ident'))) return st
  const named = [h[0], ...inside.map((t, i) => (word(t) === '_' ? { ...t, value: `__left_${i}` } : t)), h[shut]]
  return { ...st, sub: [...st.sub.slice(0, -1), { ...last, header: [...named, ...h.slice(shut + 1)] }, { ...last, header: named }] }
}
/** The names a statement declares (`x = …`, `var float x = …`, `[a, b] = …`), and where its `=` stands. */
function declares(st) {
  const h = (st.header || [])
  if (isDefinition(st)) return { names: [], at: -1 }
  let depth = 0
  const at = h.findIndex((t) => {
    if (t.kind === 'punct' && OPEN.has(t.value)) depth += 1
    if (t.kind === 'punct' && SHUT.has(t.value)) depth -= 1
    return depth === 0 && isP(t, '=')
  })
  if (at < 1 || BLOCKS.has(word(h[0]))) return { names: [], at: -1 }
  const names = isP(h[0], '[') ? h.slice(1, at - 1).map(word).filter(Boolean) : [word(h[at - 1])].filter(Boolean)
  return { names, at }
}
const headsOf = (toks) => (toks || []).map((t) => (word(t) === null ? null : word(t).split('.')[0]))
const headsIn = (st, out = new Set()) => { for (const n of [...headsOf(st.header), ...headsOf(st.body)]) if (n) out.add(n); (st.sub || []).forEach((k) => headsIn(k, out)); return out }
/** ⭐ ENGINE 162 — A FUNCTION'S OWN NAME THAT IS ALSO THE SCRIPT'S, WHERE ANOTHER FUNCTION READS THE SCRIPT'S: `Var_Func(…) =>` / `VAR = 0.0 …` beside
 *  `VAR = Var_Func(src, n)` and `getMA(…) => … VAR`. On requested bars the lines of every function stand together, so the function's own is given
 *  a name of its own; what it computes is the same. ⛔ Not where the function reads the script's before it declares its own. */
export function ownNamesApart(stmts) {
  const globals = new Set((stmts || []).flatMap((st) => declares(st).names))
  if (!globals.size) return stmts
  const defs = stmts.filter((st) => isDefinition(st) && isP((st.header || [])[1], '('))
  const about = new Map(defs.map((d) => {
    const own = new Set((d.sub || []).flatMap((k) => declares(k).names))
    const shut = d.header.findIndex((t) => isP(t, '=>'))
    const params = new Set(headsOf(d.header.slice(2, shut)))
    const reads = headsIn({ header: d.header.slice(shut + 1), sub: d.sub })
    return [d, { own, params, free: [...reads].filter((n) => globals.has(n) && !own.has(n) && !params.has(n)) }]
  }))
  let changed = false
  const out = stmts.map((st) => {
    const a = about.get(st)
    if (!a) return st
    const clash = [...a.own].filter((n) => globals.has(n) && !a.params.has(n) && defs.some((d) => d !== st && about.get(d).free.includes(n)) && (() => {
      const first = st.sub.findIndex((k) => headsIn(k).has(n))
      const { names, at } = declares(st.sub[first])
      return names.includes(n) && !headsOf(st.sub[first].header.slice(at + 1)).includes(n) && !(st.sub[first].sub || []).some((k) => headsIn(k).has(n))
    })())
    if (!clash.length) return st
    changed = true
    const said = (toks) => (toks || []).map((t, i) => {
      const n = word(t) === null ? null : word(t).split('.')[0]
      const label = isP(toks[i + 1], '=') && (isP(toks[i - 1], '(') || isP(toks[i - 1], ','))
      return n === null || label || !clash.includes(n) ? t : { ...t, value: `${n}__own${word(t).slice(n.length)}` }
    })
    const line = (k) => ({ ...k, header: said(k.header), ...(k.body ? { body: said(k.body) } : {}), ...(k.sub ? { sub: k.sub.map(line) } : {}) })
    return { ...st, sub: st.sub.map(line) }
  })
  return changed ? out : stmts
}
export function withSplitLines(given000) {
  const given00 = ownNamesApart(given000)
  const said = (given00 || []).map(endsInItsValues)
  const given0 = said.some((st, i) => st !== given00[i]) ? said : given00
  let passes = 0
  const looped = (given0 || []).map((st) => { const v = valuesOfALoop(st, passes); if (v) passes += 1; return v || st })
  const stmts = withoutUnreadValues(passes ? looped : given0, false)
  let seq = 0
  const walk = (list) => {
    let changed = false
    const flat = []
    for (let i = 0; i < (list || []).length; i += 1) {
      const given = fieldOfABlock(list, i, `__given_${seq}`)
      const bare = given ? null : unreadSwitch(list, i)
      if (given) { seq += 1; i += given.n - 1 }
      if (given || bare) changed = true
      const line = given || bare ? null : listNotMadeYet(list[i])
      if (line && line !== list[i]) changed = true
      flat.push(...(given ? given.lines : [bare || line]))
    }
    const out = flat.flatMap((st) => {
      if (st.sub && st.sub.length) {
        const arms = word((st.header || [])[0]) === 'switch' ? st.sub.map(armOnItsLines) : st.sub
        const sub = walk(arms.some((a, i) => a !== st.sub[i]) ? arms : st.sub)
        if (sub === st.sub) return [st]
        changed = true
        return [{ ...st, sub }]
      }
      const chosen = ifOfAChoice(st)
      if (chosen) { changed = true; return chosen }
      const lines = pushOfAnArm(st.header || [], `__pushed_${seq}`)
      if (!lines) return [st]
      seq += 1
      changed = true
      return lines.map((header) => ({ ...st, header }))
    })
    return changed ? out : list
  }
  return walk(stmts)
}
