// app/src/components/chart/engine/ast/pineBeforeBars.js
//
// ⭐⭐ ENGINE 155 — WHAT A SCRIPT'S OWN LINES WORK OUT BEFORE THE FIRST BAR, read by running them.
//
// The timeframe a request asks for is often worked out by lines, not by an expression: an `if` chain on the chart's own seconds, a loop
// over a list of timeframes that stops at the first that fits. Each is fixed before bar 0 (Pine takes it as a `simple string`), and none
// is an expression a reader can fold. This runs those lines, with nothing in hand but what is written, set by the member or known of the
// chart. Everything else is NOT KNOWN, and what is worked out from it is not known either: a price, the clock, a study, a `var` the script
// goes on changing. Only an answer built from known parts is given.
//
// ⛔ No bars, no drawings, no effects: a line that does not write a name asked for is not run.
import { splitMethodName } from './ufcs.js'
import { timeframeText } from '../runtime/text.js'

export const NOT_KNOWN = Symbol('not known before the first bar')
const NA = Symbol('na')
const STEPS = 20000
const WRITES = new Set([':=', '+=', '-=', '*=', '/=', '%='])
const CHANGES_A_LIST = /^(push|pop|shift|unshift|set|insert|remove|clear|sort|reverse|fill|concat|put|put_all|delete)$/
const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
const isI = (t, v) => !!t && t.kind === 'ident' && t.value === v
const known = (v) => v !== NOT_KNOWN
const num = (v) => (typeof v === 'boolean' ? Number(v) : v)
class Stop { constructor(kind) { this.kind = kind } }
/** a member of an enum (`Unit.days`): itself and nothing else */
class Member { constructor(of, name) { this.of = of; this.name = name } }
/** the values a bracket list hands back (`[q, unit]`) */
class Several { constructor(values) { this.values = values } }
/** Pine's own text functions, of texts and whole numbers in hand. ⛔ A place outside the text is not known, not cut to it. */
const TEXTS = {
  length: (s) => s.length, upper: (s) => s.toUpperCase(), lower: (s) => s.toLowerCase(), trim: (s) => s.trim(),
  contains: (s, x) => s.includes(x), startswith: (s, x) => s.startsWith(x), endswith: (s, x) => s.endsWith(x),
  substring: (s, a, b = s.length) => (a >= 0 && a <= b && b <= s.length ? s.slice(a, b) : NOT_KNOWN),
  replace_all: (s, x, y) => (x === '' ? NOT_KNOWN : s.split(x).join(y)),
  pos: (s, x) => (x === '' ? NOT_KNOWN : s.includes(x) ? s.indexOf(x) : NA),
  tonumber: (s) => (/^\d+(\.\d+)?$/.test(s) ? Number(s) : /^[A-Za-z]+$/.test(s) ? NA : NOT_KNOWN),
}
const TEXT_ARGS = { length: 's', upper: 's', lower: 's', trim: 's', contains: 'ss', startswith: 'ss', endswith: 'ss', substring: 'snn', replace_all: 'sss', tonumber: 's', pos: 'ss' }

/** the first place outside brackets where `test` holds, or -1 */
const topAt = (toks, test) => {
  let depth = 0
  for (let k = 0; k < toks.length; k += 1) {
    const t = toks[k]
    if (isP(t, '(') || isP(t, '[')) depth += 1
    else if (isP(t, ')') || isP(t, ']')) depth -= 1
    else if (depth === 0 && test(t)) return k
  }
  return -1
}
const wordOf = (st) => { const t = ((st && st.header) || [])[0]; return t && t.kind === 'ident' ? String(t.value) : '' }
const base = (t) => String(t.value).split('.')[0]
const placeOf = (st) => { const t = ((st && st.header) || [])[0]; return t && Number.isFinite(t.index) ? t.index : NaN }

/** `{ kept, names, op, rhs }` of a line that gives or changes names, or null. */
const givenBy = (h) => {
  const eq = topAt(h, (t) => t.kind === 'punct' && (t.value === '=' || WRITES.has(t.value)))
  if (eq < 1 || isI(h[0], 'for') || isI(h[0], 'if') || isI(h[0], 'while') || isI(h[0], 'switch') || isI(h[0], 'else')) return null
  const kept = isI(h[0], 'var') || isI(h[0], 'varip')
  const names = isP(h[0], '[') ? h.slice(1, eq - 1).filter((t) => t.kind === 'ident').map((t) => String(t.value))
    : [h[eq - 1]].filter((t) => t.kind === 'ident').map((t) => String(t.value))
  return names.length ? { kept, names, several: isP(h[0], '['), op: h[eq].value, rhs: h.slice(eq + 1) } : null
}

/**
 * @param stmts the script's statements ({ header, sub })
 * @param parse (tokens, the name they are given to, if one) → an expression node (throws where it is none)
 * @param split a list of statements → the same with `a = 1, b = 2` as two
 * @param leaf  (node) → a number, a text or a yes/no fixed before the first bar, or undefined
 * @param sixth whole numbers divide as decimals (Pine v6)
 * @param memberOf (name) → `[enum, field]` where the name is a member of one of the script's enums, or null
 */
export function linesBeforeBars({ stmts, parse, split, leaf, sixth, memberOf = () => null }) {
  const members = new Map()
  const member = (name) => {
    if (!name.includes('.')) return null
    if (!members.has(name)) { const m = memberOf(name); members.set(name, m ? new Member(m[0], m[1]) : null) }
    return members.get(name)
  }
  const all = split(stmts || [])
  const defs = new Map()
  for (const st of all) {
    const h = (st.header || []).filter((t, i) => !(i === 0 && isI(t, 'export')))
    const arrow = topAt(h, (t) => isP(t, '=>'))
    if (arrow > 0 && h[0].kind === 'ident' && isP(h[1], '(')) defs.set(String(h[0].value), defs.has(String(h[0].value)) ? null : { st, h, arrow })
  }
  const methods = new Set(all.flatMap((st) => { const h = (st.header || []).filter((t) => !isI(t, 'export')); return isI(h[0], 'method') && h[1] ? [String(h[1].value)] : [] }))
  const isDef = (st) => topAt(st.header || [], (t) => isP(t, '=>')) > 0 && (isP((st.header || [])[1], '(') || isP((st.header || [])[2], '(') || isP((st.header || [])[3], '('))
  // the names some line goes on changing: one kept from bar to bar is not one value then
  // (2026-12-27: a function's own names are its own. ⚰️ `var float c` of one function made another's plain `c` a name that goes on changing)
  const changed = new Set()
  const kept = new Set()
  const listsIn = new Set()   // (names a list of the script's is changed through)
  const look = (list, inDef, mine = { kept, changed }) => {
    for (const st of list || []) {
      const h = st.header || []
      const g = givenBy(h)
      if (!inDef && isDef(st)) { look([st], true, { kept: new Set(), changed: new Set() }); continue }
      if (g && g.kept) g.names.forEach((n) => mine.kept.add(n))
      if (g && WRITES.has(g.op)) g.names.forEach((n) => mine.changed.add(n.split('.')[0]))
      h.forEach((t, k) => {
        if (t.kind !== 'ident' || !isP(h[k + 1], '(')) return
        const m = splitMethodName(String(t.value))
        if (m && CHANGES_A_LIST.test(m.method)) {
          const on = m.recv === 'array' || m.recv === 'map' || m.recv === 'matrix' ? (h[k + 2] && h[k + 2].kind === 'ident' ? base(h[k + 2]) : '') : m.recv.split('.')[0]
          changed.add(on)
          listsIn.add(on)
          if (inDef) kept.add(on)
        }
      })
      look(st.sub, inDef, mine)
    }
  }
  look(all, false)
  const ownOf = new Map()
  /** what the lines of one function keep and change */
  const ownNames = (lines) => {
    if (!ownOf.has(lines)) { const mine = { kept: new Set(), changed: new Set() }; look(lines, true, mine); ownOf.set(lines, mine) }
    return ownOf.get(lines)
  }
  const goesOn = (n, scope = null) => {
    if (listsIn.has(n) && kept.has(n)) return !(settling && settling.name === n)
    let s = scope
    while (s && !s.fn) s = s.up
    const mine = s ? s.fn : { kept, changed }
    return mine.kept.has(n) && mine.changed.has(n) && !(settling && settling.name === n)
  }
  /** ⭐⭐ ENGINE 159 — a kept name the lines write the same way on every bar (`var int n = 0`, `if pick == "5"`, `n := 5`) is one value: what
   *  bar 0 leaves here and what the next bar leaves here agree. ⛔ Written by the script's own
   *  top-level lines alone, and no list (its places change under every name that holds it). */
  let settling = null
  const settledKept = (name) => {
    if (settling || listsIn.has(name)) return NOT_KNOWN
    const all = facts.filter((f) => f.writes.has(name))
    const first = all[0]
    if (!first || first.at >= place || first.g.length !== 1 || all.some((f) => f.at <= asked && asked <= f.to)) return NOT_KNOWN
    const g0 = givenBy(first.g[0].header || [])
    if (!g0 || !g0.kept || g0.several || g0.names[0] !== name || all.slice(1).some((f) => f.g.some((st) => { const g = givenBy(st.header || []); return g && !WRITES.has(g.op) && g.names.includes(name) }))) return NOT_KNOWN
    const [was, here] = [place, place]
    settling = { name }
    try {
      /** the lines that write it, in order, from what the bar before left: what it is at the place asked from, and after the last of them */
      const bar = (from) => {
        const own = { names: new Map(from === undefined ? [] : [[name, from]]), up: null }
        settling.first = from === undefined
        let at
        for (const f of from === undefined ? all : all.slice(1)) {
          if (f.at >= here && at === undefined) at = own.names.get(name)
          place = f.at
          bring(new Set([...f.writes].filter((n) => n !== name)), own)
          run(f.g, own)
        }
        const end = own.names.get(name)
        return [at === undefined ? end : at, end]
      }
      const [a0, e0] = bar(undefined)
      if (![a0, e0].every((v) => ['string', 'number', 'boolean'].includes(typeof v))) return NOT_KNOWN
      // (nothing else a line reads moves from bar to bar, so the same twice is the same for ever)
      return bar(e0)[0] === a0 ? a0 : NOT_KNOWN
    } finally { settling = null; place = was }
  }

  let left = 0
  const step = () => { left -= 1; if (left < 0) throw new Stop('long') }
  const reading = new Set()
  const top = new Map()
  let place = Infinity       // the line being run

  /** every name a list of lines gives or changes */
  const writesOf = (list, out = new Set()) => {
    for (const st of list || []) {
      const h = st.header || []
      const g = givenBy(h)
      if (g) g.names.forEach((n) => out.add(n.split('.')[0]))
      h.forEach((t, k) => { if (t.kind === 'ident' && isP(h[k + 1], '(')) { const m = splitMethodName(String(t.value)); if (m && CHANGES_A_LIST.test(m.method)) out.add(m.recv === 'array' && h[k + 2] ? base(h[k + 2]) : m.recv.split('.')[0]) } })
      writesOf(st.sub, out)
    }
    return out
  }
  // an `if` and its `else` lines are one
  const groups = []
  for (const st of all) { if (wordOf(st) === 'else' && groups.length) groups[groups.length - 1].push(st); else groups.push([st]) }
  const lastPlace = (list) => (list || []).reduce((m, st) => Math.max(m, ...(st.header || []).map((t) => (Number.isFinite(t.index) ? t.index : -1)), lastPlace(st.sub)), -1)
  const facts = groups.filter((g) => !isDef(g[0])).map((g) => ({ g, at: placeOf(g[0]), to: lastPlace(g), writes: writesOf(g) }))
  let asked = Infinity       // the place asked from
  let inDef = false          // …which is a line of a function: called further down, after every line that may change a name
  /** A name of the script's own top-level lines, as those above the line being run leave it; undefined where none gives it. */
  const topValue = (name) => {
    const mine = facts.filter((f) => f.writes.has(name) && f.at < place && !(f.at <= asked && asked <= f.to))
    if (inDef && facts.some((f) => f.writes.has(name) && f.at >= asked)) return NOT_KNOWN
    if (!mine.length) return undefined
    if (goesOn(name)) return settledKept(name)
    const key = `${name}|${mine[mine.length - 1].at}`
    if (top.has(key)) return top.get(key)
    if (reading.has(key)) return NOT_KNOWN
    reading.add(key)
    const was = place
    try {
      const own = { names: new Map(), up: null }
      for (const f of mine) { place = f.at; bring(f.writes, own); run(f.g, own) }
      const v = own.names.has(name) ? own.names.get(name) : NOT_KNOWN
      top.set(key, v)
      return v
    } finally { place = was; reading.delete(key) }
  }
  /** the other names a block changes are in hand before it runs: a loop counts in them from pass to pass */
  const bring = (names, own) => { for (const n of names) if (!find(own, n)) { const v = topValue(n); if (v !== undefined) own.names.set(n, v) } }
  const find = (scope, name) => { for (let s = scope; s; s = s.up) if (s.names.has(name)) return s; return null }

  const divide = (a, b) => {
    const q = a / b
    // (before version 6 two whole numbers may divide as whole ones: which, their qualifiers say)
    return Number.isInteger(q) || sixth || !Number.isInteger(a) || !Number.isInteger(b) ? q : { cut: Math.trunc(q), whole: q }
  }
  const both = (v, f) => { if (v && typeof v === 'object' && 'cut' in v) { const a = f(v.cut); return a === f(v.whole) ? a : NOT_KNOWN } return f(v) }
  const binary = (op, a, b) => {
    if (!known(a) || !known(b) || a instanceof Several || b instanceof Several) return NOT_KNOWN
    if (a instanceof Member || b instanceof Member) return a.of === b.of && a.of !== undefined && (op === '==' || op === '!=') ? (a === b) === (op === '==') : NOT_KNOWN
    if (a === NA || b === NA) return ['+', '-', '*', '/', '%'].includes(op) ? NA : NOT_KNOWN
    if (typeof a === 'string' || typeof b === 'string') {
      if (typeof a !== typeof b) return NOT_KNOWN
      return op === '+' ? a + b : op === '==' ? a === b : op === '!=' ? a !== b : NOT_KNOWN
    }
    if (Array.isArray(a) || Array.isArray(b)) return NOT_KNOWN
    const one = { '==': (x, y) => x === y, '!=': (x, y) => x !== y, '<': (x, y) => x < y, '>': (x, y) => x > y, '<=': (x, y) => x <= y, '>=': (x, y) => x >= y }[op]
    if (one) return both(num(a), (x) => both(num(b), (y) => one(x, y)))
    if (typeof num(a) !== 'number' || typeof num(b) !== 'number') return NOT_KNOWN
    const [x, y] = [num(a), num(b)]
    const got = op === '+' ? x + y : op === '-' ? x - y : op === '*' ? x * y : op === '/' ? (y === 0 ? NOT_KNOWN : divide(x, y)) : op === '%' ? (y === 0 ? NOT_KNOWN : x % y) : NOT_KNOWN
    return typeof got === 'number' && !Number.isFinite(got) ? NOT_KNOWN : got
  }
  const truth = (v) => (v === NA ? false : typeof num(v) === 'number' ? num(v) !== 0 : NOT_KNOWN)
  const MATHS = { floor: Math.floor, ceil: Math.ceil, abs: Math.abs, sign: Math.sign, round: (x) => Math.floor(x + 0.5), int: Math.trunc, float: (x) => x }
  const listCall = (list, method, args) => {
    if (!Array.isArray(list) || args.some((a) => !known(a))) return NOT_KNOWN
    const at = (i) => (Number.isInteger(i) && i >= 0 && i < list.length ? list[i] : NOT_KNOWN)
    switch (method) {
      case 'size': return list.length
      case 'get': return at(args[0])
      case 'first': return at(0)
      case 'last': return at(list.length - 1)
      case 'includes': return list.includes(args[0])
      case 'indexof': return list.indexOf(args[0])
      case 'push': list.push(args[0]); return NA
      case 'unshift': list.unshift(args[0]); return NA
      case 'pop': return list.length ? list.pop() : NOT_KNOWN
      case 'shift': return list.length ? list.shift() : NOT_KNOWN
      case 'clear': list.length = 0; return NA
      case 'set': if (at(args[0]) === NOT_KNOWN) return NOT_KNOWN; list[args[0]] = args[1]; return NA
      default: return NOT_KNOWN
    }
  }
  const value = (node, scope) => {
    step()
    if (!node || typeof node !== 'object') return NOT_KNOWN
    switch (node.type) {
      case 'number': return typeof node.value === 'number' ? node.value : NOT_KNOWN
      case 'string': return String(node.value)
      case 'unary': {
        const v = value(node.arg, scope)
        if (!known(v) || v === NA) return v
        if (node.op === 'not') { const t = truth(v); return known(t) ? !t : t }
        return typeof num(v) === 'number' ? (node.op === '-' ? -num(v) : num(v)) : NOT_KNOWN
      }
      case 'binary': {
        const a = value(node.left, scope)
        if (node.op === 'and' || node.op === 'or') {
          const l = known(a) ? truth(a) : a
          if (known(l) && l === (node.op === 'or')) return l
          const b = value(node.right, scope)
          const r = known(b) ? truth(b) : b
          return known(r) && r === (node.op === 'or') ? r : known(l) ? r : NOT_KNOWN
        }
        return binary(node.op, a, value(node.right, scope))
      }
      case 'ternary': {
        const t = truth(value(node.test, scope))
        return known(t) ? value(t ? node.yes : node.no, scope) : NOT_KNOWN
      }
      case 'collection': return Array.isArray(node.elements) && node.elements.length > 1 ? new Several(node.elements.map((n) => value(n, scope))) : NOT_KNOWN
      case 'name': {
        if (node.name === 'na') return NA
        if (node.name === 'true' || node.name === 'false') return node.name === 'true'
        // (engine 159: the first bar, then any after it, are what `settledKept` runs: `if barstate.isfirst` / `tf := pick()` is one value)
        if (node.name === 'barstate.isfirst' && settling) return settling.first
        const at = find(scope, node.name)
        if (at) return at.names.get(node.name)
        const one = member(node.name)
        if (one) return one
        const mine = node.name.includes('.') ? undefined : topValue(node.name)
        if (mine !== undefined) return mine
        const v = leaf(node)
        return v === undefined || v === null ? NOT_KNOWN : v
      }
      case 'call': return called(node, scope)
      case 'method': return listCall(value(node.recv, scope), String(node.name), (node.args || []).map((a) => value(a.value, scope)))
      default: return NOT_KNOWN
    }
  }
  const called = (node, scope) => {
    const name = String(node.name)
    const args = (node.args || []).map((a) => a && a.value)
    if (defs.has(name)) return callOf(defs.get(name), node, scope)
    if (/^(input|timeframe|syminfo)(\.|$)/.test(name)) {
      // (`timeframe.in_seconds(tf)` of a name these lines hold: asked of the text it holds here)
      // (engine 159: and `timeframe.from_seconds(n)` of a number they work out)
      if (name === 'timeframe.from_seconds' && args.length === 1) {
        const n = value(args[0], scope)
        const v = typeof n === 'number' ? timeframeText(n) : null
        return typeof v === 'string' ? v : NOT_KNOWN
      }
      const onChart = !args.length || (args[0] && args[0].type === 'name' && args[0].name === 'timeframe.period')
      const held = name === 'timeframe.in_seconds' && !onChart ? value(args[0], scope) : null
      const v = leaf(typeof held === 'string' ? { ...node, args: [{ ...node.args[0], value: { type: 'string', value: held, tok: node.tok } }] } : node)
      return v === undefined || v === null || (held !== null && typeof held !== 'string') ? NOT_KNOWN : v
    }
    const m = splitMethodName(name)
    if (name === 'runtime.error') throw new Stop('stopped')   // (the script ends there: nothing after it is worked out)
    if (m && methods.has(m.method)) return NOT_KNOWN
    if (name === 'array.from') { const l = args.map((a) => value(a, scope)); return l.every(known) ? l : NOT_KNOWN }
    if (/^array\.new(_\w+)?$/.test(name)) {
      const [n, v] = [args.length ? value(args[0], scope) : 0, args.length > 1 ? value(args[1], scope) : NA]
      return Number.isInteger(n) && n >= 0 && n < 1000 && known(v) ? Array(n).fill(v) : NOT_KNOWN
    }
    if (m && m.recv === 'array') return listCall(value(args[0], scope), m.method, args.slice(1).map((a) => value(a, scope)))
    if (m && !['math', 'str', 'ta', 'request', 'color'].includes(m.recv)) {
      const on = value({ type: 'name', name: m.recv, tok: node.tok }, scope)
      return listCall(on, m.method, args.map((a) => value(a, scope)))
    }
    const got = args.map((a) => value(a, scope))
    if (got.some((v) => !known(v) || v instanceof Several) || (node.args || []).some((a) => a && a.name)) return NOT_KNOWN
    const fn = m && m.recv === 'math' ? m.method : m ? '' : name
    if (m && m.recv === 'str' && Object.prototype.hasOwnProperty.call(TEXTS, m.method)) {
      const takes = TEXT_ARGS[m.method]
      const fits = got.length <= takes.length && got.length >= (m.method === 'substring' ? 2 : takes.length)
      return fits && got.every((v, i) => (takes[i] === 's' ? typeof v === 'string' : Number.isInteger(v))) ? TEXTS[m.method](...got) : NOT_KNOWN
    }
    if (name === 'na') return got[0] === NA
    if (name === 'nz') return got[0] === NA ? (got.length > 1 ? got[1] : 0) : got[0]
    if (name === 'str.tostring' || name === 'tostring') {
      return got.length === 1 && typeof got[0] === 'string' ? got[0] : got.length === 1 && Number.isInteger(got[0]) && Math.abs(got[0]) < 1e9 ? String(got[0]) : NOT_KNOWN
    }
    if (Object.prototype.hasOwnProperty.call(MATHS, fn) && got.length === 1) return got[0] === NA ? NA : both(num(got[0]), (x) => (typeof x === 'number' ? MATHS[fn](x) : NOT_KNOWN))
    if ((fn === 'max' || fn === 'min') && got.length > 1 && got.every((v) => typeof v === 'number')) return Math[fn](...got)
    return NOT_KNOWN
  }
  let deep = 0
  const callOf = (def, node, scope) => {
    if (!def || deep > 6) return NOT_KNOWN
    deep += 1
    try {
      const { h, arrow, st } = def
      const line = h.slice(arrow + 1)
      if (!def.body) def.body = line.length ? [{ header: line, sub: [] }] : st.sub || []
      const own = { names: new Map(), up: null, fn: ownNames(def.body) }
      const params = []
      let depth = 0
      for (const t of h.slice(2, arrow - 1)) {
        if (isP(t, '(') || isP(t, '[')) depth += 1
        if (isP(t, ')') || isP(t, ']')) depth -= 1
        if (depth === 0 && isP(t, ',')) params.push([])
        else { if (!params.length) params.push([]); params[params.length - 1].push(t) }
      }
      const given = node.args || []
      if (given.length > params.length) return NOT_KNOWN   // (Pine stops there)
      params.forEach((p, i) => {
        const eq = topAt(p, (t) => isP(t, '='))
        const name = (eq < 0 ? p : p.slice(0, eq)).filter((t) => t.kind === 'ident').pop()
        if (!name) return
        const a = given.find((x) => x && x.name === name.value) || (given[i] && !given[i].name ? given[i] : null)
        own.names.set(String(name.value), a ? value(a.value, scope) : eq > 0 ? value(parse(p.slice(eq + 1)), own) : NOT_KNOWN)
      })
      return run(def.body, own)
    } finally { deep -= 1 }
  }

  /** what a line under a test that is not known may write is not known */
  const forget = (list, scope) => { for (const n of writesOf(list)) { const at = find(scope, n); if (at) at.names.set(n, NOT_KNOWN); else scope.names.set(n, NOT_KNOWN) } }
  const jumps = (list) => (list || []).some((st) => (st.header || []).some((t) => isI(t, 'break') || isI(t, 'continue')) || jumps(st.sub))
  /** `if`, `switch`, `for`, `while`, with the lines under them: the value of the last line run */
  const block = (toks, sub, more, scope) => {
    const word = String(toks[0].value)
    const inner = () => ({ names: new Map(), up: scope })
    if (word === 'if') {
      const arms = [{ test: toks.slice(1), sub }, ...more.map((s) => ({ test: isI((s.header || [])[1], 'if') ? s.header.slice(2) : null, sub: s.sub }))]
      for (let k = 0; k < arms.length; k += 1) {
        const t = arms[k].test === null ? true : truth(value(parse(arms[k].test), scope))
        if (!known(t)) {
          // (a turn that may or may not end here: nothing the loop writes is known)
          if (arms.slice(k).some((a) => jumps(a.sub))) throw new Stop('dark')
          arms.slice(k).forEach((a) => forget(a.sub, scope))
          return NOT_KNOWN
        }
        if (t) return run(arms[k].sub || [], inner())
      }
      return NA
    }
    if (word === 'switch') {
      const subject = toks.length > 1 ? value(parse(toks.slice(1)), scope) : null
      for (const st of sub || []) {
        const h = st.header || []
        const at = topAt(h, (t) => isP(t, '=>'))
        const t = at === 0 ? true : subject === null ? truth(value(parse(h.slice(0, at)), scope)) : binary('==', subject, value(parse(h.slice(0, at)), scope))
        if (!known(t)) { if (jumps(sub)) throw new Stop('dark'); forget(sub, scope); return NOT_KNOWN }
        if (t) return run(h.length > at + 1 ? [{ header: h.slice(at + 1), sub: st.sub }] : st.sub || [], inner())
      }
      return NA
    }
    const turns = function* () {
      const list = topAt(toks, (t) => isI(t, 'in'))
      if (word === 'while') { for (;;) { const t = truth(value(parse(toks.slice(1)), scope)); if (!known(t)) throw new Stop('dark'); if (!t) return; yield [] } }
      if (list > 0) {
        const on = value(parse(toks.slice(list + 1)), scope)
        if (!Array.isArray(on)) throw new Stop('dark')
        const names = toks.slice(1, list).filter((t) => t.kind === 'ident').map((t) => String(t.value))
        for (let i = 0; i < on.length; i += 1) yield names.length > 1 ? [[names[0], i], [names[1], on[i]]] : [[names[names.length - 1], on[i]]]
        return
      }
      const [eq, to, by] = [topAt(toks, (t) => isP(t, '=')), topAt(toks, (t) => isI(t, 'to')), topAt(toks, (t) => isI(t, 'by'))]
      if (eq < 2 || to < eq) throw new Stop('dark')
      const from = value(parse(toks.slice(eq + 1, to)), scope)
      const end = value(parse(toks.slice(to + 1, by > 0 ? by : undefined)), scope)
      const each = by > 0 ? value(parse(toks.slice(by + 1)), scope) : 1
      if (![from, end, each].every((v) => typeof v === 'number') || !(each > 0)) throw new Stop('dark')
      for (let i = from; from <= end ? i <= end : i >= end; i += from <= end ? each : -each) yield [[String(toks[eq - 1].value), i]]
    }
    let last = NA
    try {
      for (const names of turns()) {
        step()
        const s = inner()
        names.forEach(([n, v]) => s.names.set(n, v))
        try { last = run(sub || [], s) } catch (e) {
          if (!(e instanceof Stop) || (e.kind !== 'break' && e.kind !== 'continue')) throw e
          if (e.kind === 'break') break
        }
      }
    } catch (e) {
      if (!(e instanceof Stop) || e.kind !== 'dark') throw e
      forget(sub, scope)
      return NOT_KNOWN
    }
    return last
  }
  const BLOCK = /^(if|switch|for|while)$/
  /** Runs lines in order and answers the last one's value. */
  const run = (list0, scope) => {
    const list = split(list0)
    let last = NA
    for (let k = 0; k < list.length; k += 1) {
      step()
      const st = list[k]
      const h = st.header || []
      if (!h.length || wordOf(st) === 'else') continue
      const more = []
      for (let j = k + 1; j < list.length && wordOf(list[j]) === 'else'; j += 1) more.push(list[j])
      const word = wordOf(st)
      if (h.length === 1 && (word === 'break' || word === 'continue')) throw new Stop(word)
      const g = givenBy(h)
      const of = (toks, name) => {
        const isBlock = toks[0] && toks[0].kind === 'ident' && BLOCK.test(toks[0].value)
        try { return isBlock ? block(toks, st.sub, more, scope) : value(parse(toks, name), scope) } catch (e) {
          if (e instanceof Stop) throw e
          if (isBlock) { if (jumps(st.sub) && !/^(for|while)$/.test(toks[0].value)) throw new Stop('dark'); [st, ...more].forEach((x) => forget(x.sub, scope)) }
          return NOT_KNOWN
        }
      }
      if (!g) { last = of(h); continue }
      if (g.several && g.op === '=') {
        const v = of(g.rhs)
        const each = v instanceof Several && v.values.length === g.names.length ? v.values : null
        g.names.forEach((n, i) => scope.names.set(n, each && !goesOn(n, scope) ? each[i] : NOT_KNOWN))
        last = NOT_KNOWN
        continue
      }
      if (g.several || g.names[0].includes('.')) { of(g.rhs); g.names.forEach((n) => scope.names.set(n.split('.')[0], NOT_KNOWN)); last = NOT_KNOWN; continue }
      const n = g.names[0]
      let v = of(g.rhs, n)
      if (WRITES.has(g.op)) {
        const at = find(scope, n) || scope
        if (g.op !== ':=') v = binary(g.op[0], at.names.has(n) ? at.names.get(n) : NOT_KNOWN, v)
        if (goesOn(n, scope)) v = NOT_KNOWN
        at.names.set(n, v)
      } else scope.names.set(n, goesOn(n, scope) ? NOT_KNOWN : v)
      last = v
    }
    return last
  }

  /** The lines above the place asked from, run in order; the block that holds it is gone into, a loop's names being those of any turn. */
  const upTo = (list0, scope) => {
    const list = split(list0 || [])
    for (let k = 0; k < list.length; k += 1) {
      const st = list[k]
      if (!(placeOf(st) < asked)) return
      const group = [st]
      while (k + 1 < list.length && wordOf(list[k + 1]) === 'else') { k += 1; group.push(list[k]) }
      place = placeOf(st)
      if (lastPlace(group) < asked) { bring(writesOf(group), scope); run(group, scope); continue }
      const held = group.find((x) => placeOf(x) <= asked && asked <= lastPlace([x]))
      if (!held) return
      const h = held.header || []
      if (h.some((t) => t.index === asked) || !(held.sub && held.sub.length) || lastPlace([{ header: h }]) >= asked) return
      bring(writesOf(group), scope)
      if (h.some((t) => isI(t, 'for') || isI(t, 'while'))) { forget(held.sub, scope); h.forEach((t) => { if (t.kind === 'ident' && !BLOCK.test(t.value)) scope.names.set(String(t.value), NOT_KNOWN) }); return }
      upTo(held.sub, scope)
      return
    }
  }
  /** What `node`, standing at `at`, is before the first bar: a number, a text or a yes/no; null where that is not known.
   *  `lines`: those of the function it stands in, `params` what that function is handed (⛔ engine 159: never the script's own of the same name:
   *  `h(bool u) =>` / `tf = u ? "M" : "W"` with a setting `u` read the setting). */
  return (node, at, lines = null, params = []) => {
    if (!Number.isFinite(at)) return null
    left = STEPS
    top.clear()
    asked = at
    inDef = !!lines
    try {
      const scope = { names: new Map(), up: null, fn: lines ? ownNames(lines) : null }
      for (const p of params) { const v = leaf({ type: 'name', name: p, tok: node.tok }); scope.names.set(p, v === undefined || v === null ? NOT_KNOWN : v) }
      if (lines) upTo(lines, scope)
      else { const f = facts.find((x) => x.at <= at && at <= x.to); if (f) { place = f.at; upTo(f.g, scope) } }
      place = at
      const v = value(node, scope)
      return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : null
    } catch (e) {
      if (e instanceof Stop) return null
      throw e
    }
  }
}
