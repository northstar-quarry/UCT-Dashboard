// app/src/components/chart/engine/ast/pineConstants.js
//
// ⭐⭐ ENGINE 162 — WHAT TRADINGVIEW SETTLES BEFORE THE FIRST BAR, AND SO WHERE WHOLE NUMBERS DIVIDE WHOLE.
//
// Before Pine 6, `7 / 5` is 1 where both sides are settled constants and 1.4 anywhere else. Read on NYSE:RDDT, 1D, 694 days, over 230 forms
// (`hist-check-950` to `-957`, Pine 3, 4, 5 and 6):
//   · A HELPER'S CALL is settled when its RESULT follows from constants alone: `f(x) => 7 / x`, `f(5)` is 1, and so is `f(s, x) => 7 / x` handed `close`
//     and 5 in Pine 5, for the result never reads `s`. Where the result reads anything that moves, its inputs are ordinary numbers: the smoothing helper
//     `a = 2 / (length + 1)` … `a * src + (1 - a) * nz(v[1])` handed `close` and 5 divides into 0.333, not into 0.
//     Pine 4 asks more: every argument a constant, no `if`, no `:=`, and no built-in asked about an argument. Pine 3 settles no call of a helper.
//   · `math.max(5, 4)`, `math.round(5.2)`, `int(5)`, `str.length("abc")`, `true ? 5 : 6`, a `var` nothing changes: constants. In Pine 5 also an `if` or a
//     `switch` whose test is one, `[a, b] = f()`, and a name given a new constant on a line of its own (in Pine 4 a `:=` ends that).
//   · NOT constants: an input, a parameter with a type written before it, a loop's counter, a name an `if` changes, `nz(5)`, a record's field, a list's entry.
//   · From Pine 5 a constant asked of another timeframe is that constant on every bar, before its first bar has closed too.
//
// One pass, over the tokens both lanes start from. Every `/` it could read is marked `judged`, with `quotient` where it divides whole
// (`pine.js::pineConstIntValue` reads the mark), and a call it settled is written as its number where a whole division inside it depends on what the
// call was handed.
// ⛔ A helper is settled only where nothing in it acts: a drawing, a list changed, an alert, a request leave the call as it was written.

import { versionAt } from './pineLibraryVersion.js'

const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
const word = (t) => (t && t.kind === 'ident' ? String(t.value) : null)
const OPEN = new Set(['(', '['])
const SHUT = new Set([')', ']'])
const WRITES = new Set([':=', '+=', '-=', '*=', '/=', '%='])
const BLOCKS = new Set(['if', 'else', 'for', 'while', 'switch'])
const TYPES = new Set(['int', 'float', 'bool', 'string', 'color', 'const'])
const ACTS = /(^|\.)(new\w*|copy|push|unshift|set\w*|insert|remove|pop|shift|clear|delete|fill|sort|reverse|concat|alert\w*|plot\w*|bgcolor|barcolor|hline|security\w*|financial|quandl|seed|error|info|warning|entry|exit|order|close|close_all|cancel\w*|input\w*)$/

/** `toks` cut at its own top-level `value`s. */
function cutAt(toks, value) {
  const out = [[]]
  let depth = 0
  for (const t of toks) {
    if (t.kind === 'punct' && OPEN.has(t.value)) depth += 1
    if (t.kind === 'punct' && SHUT.has(t.value)) depth -= 1
    if (depth === 0 && isP(t, value)) out.push([])
    else out[out.length - 1].push(t)
  }
  return out
}
const topAt = (toks, test) => {
  let depth = 0
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i]
    if (t.kind === 'punct' && OPEN.has(t.value)) depth += 1
    if (t.kind === 'punct' && SHUT.has(t.value)) depth -= 1
    if (depth === 0 && test(t)) return i
  }
  return -1
}

/** `x = …`, `var int x = …`, `x := …`, `[a, b] = …` → what is written, or null. */
function writeOf(toks) {
  const at = topAt(toks, (t) => t.kind === 'punct' && (t.value === '=' || WRITES.has(t.value)))
  if (at < 1) return null
  const op = toks[at].value
  const rhs = toks.slice(at + 1)
  if (isP(toks[0], '[')) return op === '=' ? { names: toks.slice(1, at - 1).map(word).filter(Boolean), op, rhs, words: [], tuple: true } : null
  const name = word(toks[at - 1])
  const words = toks.slice(0, at - 1).map(word)
  if (name === null || words.some((w) => w === null)) return { names: [], op, rhs, words: ['?'] }
  return { names: [name], op, rhs, words }
}

/** @param {{tokens: object[], indents: object[], version: number|null}} lexed @param {{blockStatements: Function, parseWholeExpression: Function}} read */
export function withConstants(lexed, { blockStatements, parseWholeExpression }) {
  const { tokens, indents, version } = lexed
  if (!tokens.some((t, i) => isP(t, '/') || (/^(request\.)?security$/.test(word(t) || '') && isP(tokens[i + 1], '(')))) return lexed
  let stmts
  try { stmts = blockStatements(tokens, indents, 0) } catch { return lexed }

  const parsed = new Map()
  const parse = (toks) => {
    if (!toks.length) return null
    if (!parsed.has(toks[0])) parsed.set(toks[0], new Map())
    const of = parsed.get(toks[0])
    if (!of.has(toks.length)) { let node = null; try { node = parseWholeExpression(toks) } catch { node = null } of.set(toks.length, node) }
    return of.get(toks.length)
  }
  const pineOf = (toks) => { const v = versionAt(toks[0], version); return Number.isFinite(v) ? v : 1 }

  // ── the script's functions, told by their one name ──
  const fns = new Map()
  for (const st of stmts) {
    const h = st.header || []
    const arrow = topAt(h, (t) => isP(t, '=>'))
    if (arrow < 0) continue
    const at = h.findIndex((t) => isP(t, '('))
    const name = at > 0 ? word(h[at - 1]) : null
    if (name === null) continue
    fns.set(name, fns.has(name) || at !== 1 ? null : {
      st, version: pineOf(h),
      params: h.slice(2, arrow - 1).length ? cutAt(h.slice(2, arrow - 1), ',').map((p) => {
        const eq = p.findIndex((t) => isP(t, '='))
        const said = eq < 0 ? p : p.slice(0, eq)
        return { name: word(said[said.length - 1]), typed: said.length > 1, given: eq < 0 ? null : p.slice(eq + 1) }
      }) : [],
      body: h.slice(arrow + 1).length ? [{ header: h.slice(arrow + 1), sub: st.sub }] : st.sub || [],
    })
  }

  // ── a scope: name → a constant, or null for a name that is none ──
  const child = (up) => ({ names: new Map(), up })
  const find = (scope, name) => { for (let s = scope; s; s = s.up) if (s.names.has(name)) return s.names.get(name); return null }
  let spent = 0
  let cut = false // did a whole division leave something out?

  const whole = (v) => !!v && v.int === true
  const isNum = (v) => !!v && typeof v.n === 'number'
  const numOf = (n, int, asked) => (Number.isFinite(n) && (!int || Number.isSafeInteger(n)) ? { n: n + 0, int, asked } : null)
  const MADE = {
    __proto__: null,
    max: (v) => numOf(Math.max(...v.map((x) => x.n)), v.every(whole)),
    min: (v) => numOf(Math.min(...v.map((x) => x.n)), v.every(whole)),
    abs: (v) => (v.length === 1 ? numOf(Math.abs(v[0].n), whole(v[0])) : null),
    round: (v) => (v.length === 1 ? numOf(Math.sign(v[0].n) * Math.floor(Math.abs(v[0].n) + 0.5), true) : null),
    floor: (v) => (v.length === 1 ? numOf(Math.floor(v[0].n), true) : null),
    ceil: (v) => (v.length === 1 ? numOf(Math.ceil(v[0].n), true) : null),
  }
  const constOf = (node, scope, pine, depth = 0) => {
    spent += 1
    if (!node || depth > 48 || spent > 200000) return null
    const sub = (n) => constOf(n, scope, pine, depth + 1)
    switch (node.type) {
      case 'number': {
        const t = node.tok || {}
        if (t.value === 'true' || t.value === 'false') return { b: t.value === 'true' }
        return t.kind === 'number' ? numOf(node.value, /^\d+$/.test(String(t.raw))) : null
      }
      case 'string': return typeof node.value === 'string' ? { s: node.value } : null
      case 'name': return find(scope, node.name)
      case 'unary': {
        const a = sub(node.arg)
        if (!a) return null
        if (node.op === 'not') return typeof a.b === 'boolean' ? { b: !a.b, asked: a.asked } : null
        return node.op === '-' && isNum(a) ? numOf(-a.n, a.int, a.asked) : null
      }
      case 'ternary': {
        const t = sub(node.test)
        if (!t || typeof t.b !== 'boolean') return null
        const [yes, no] = [sub(node.yes), sub(node.no)]
        const v = yes && no ? (t.b ? yes : no) : null
        return v && { ...v, asked: t.asked || v.asked }
      }
      case 'binary': {
        const a = sub(node.left)
        const b = a && sub(node.right)
        if (!b) return null
        const asked = a.asked || b.asked
        if (typeof a.b === 'boolean' && typeof b.b === 'boolean') {
          return node.op === 'and' ? { b: a.b && b.b, asked } : node.op === 'or' ? { b: a.b || b.b, asked } : null
        }
        if (typeof a.s === 'string' && typeof b.s === 'string') {
          return node.op === '==' ? { b: a.s === b.s, asked } : node.op === '!=' ? { b: a.s !== b.s, asked } : null
        }
        if (!isNum(a) || !isNum(b)) return null
        const int = a.int && b.int
        switch (node.op) {
          case '+': return numOf(a.n + b.n, int, asked)
          case '-': return numOf(a.n - b.n, int, asked)
          case '*': return numOf(a.n * b.n, int, asked)
          case '%': return int && b.n !== 0 ? numOf(a.n % b.n, true, asked) : null
          case '/': {
            if (b.n === 0) return null
            if (!int || versionAt(node.tok, pine) >= 6) return numOf(a.n / b.n, false, asked)
            if (a.n % b.n !== 0) cut = true
            return numOf(Math.trunc(a.n / b.n), true, asked)
          }
          case '>': return { b: a.n > b.n, asked }
          case '<': return { b: a.n < b.n, asked }
          case '>=': return { b: a.n >= b.n, asked }
          case '<=': return { b: a.n <= b.n, asked }
          case '==': return { b: a.n === b.n, asked }
          case '!=': return { b: a.n !== b.n, asked }
          default: return null
        }
      }
      case 'call': {
        const name = String(node.name)
        const args = node.args || []
        if (fns.has(name)) return called(fns.get(name), args, scope, pine, depth)
        const bare = pine >= 5 ? (name.startsWith('math.') ? name.slice(5) : name === 'int' ? name : null) : pine >= 3 ? name : null
        if (args.some((a) => a.name)) return null
        const v = args.map((a) => sub(a.value))
        // (Pine 4: `max(x, 4)` asked about a parameter is settled no more)
        if (!v.length || v.some((x) => !x || (pine < 5 && x.asked))) return null
        if (name === 'str.length' && pine >= 4) return v.length === 1 && typeof v[0].s === 'string' ? numOf(v[0].s.length, true) : null
        if (!v.every(isNum)) return null
        return bare === 'int' ? (v.length === 1 ? numOf(Math.trunc(v[0].n), true) : null) : bare !== null && MADE[bare] ? MADE[bare](v) : null
      }
      default: return null
    }
  }

  /** What a block's last line hands back, its lines read in order; null where that is no constant, or where a line acts. */
  const blockValue = (list, scope, pine, depth) => {
    const here = child(scope)
    const moved = movedIn(list, pine)
    for (let i = 0; i < list.length; i += 1) {
      const pieces = cutAt(list[i].header || [], ',')
      for (let p = 0; p < pieces.length; p += 1) {
        const lastPiece = p === pieces.length - 1
        const st = { header: pieces[p], sub: lastPiece ? list[i].sub : [] }
        let end = i + 1
        while (end < list.length && word((list[end].header || [])[0]) === 'else') end += 1
        const last = lastPiece && end === list.length
        const w = BLOCKS.has(word(pieces[p][0])) ? null : writeOf(pieces[p])
        const v = lineValue(w ? w.rhs : pieces[p], st.sub || [], list.slice(i + 1, end), here, pine, depth)
        if (v === ACTING) return null
        if (w) keep(here, w, v, moved, pine)
        if (last) return w ? (w.names.length === 1 ? find(here, w.names[0]) : null) : v
      }
      while (i + 1 < list.length && word((list[i + 1].header || [])[0]) === 'else') i += 1
    }
    return null
  }
  const ACTING = Symbol('acts')
  const quiet = (toks) => toks.every((t, i) => !isP(toks[i + 1], '(') || t.kind !== 'ident' || (!ACTS.test(String(t.value)) && !fns.has(String(t.value))))
  const quietBlock = (list) => (list || []).every((s) => quiet(s.header || []) && quietBlock(s.sub))
  /** The value of a right-hand side, or of a line by itself: an expression, a list, an `if` chain or a `switch`. */
  const lineValue = (toks, sub, chain, scope, pine, depth) => {
    const head = word(toks[0])
    if (BLOCKS.has(head)) {
      const v = pine === 5 && head === 'if' ? chainValue(toks, sub, chain, scope, pine, depth) : pine === 5 && head === 'switch' ? switchValue(toks, sub, scope, pine, depth) : null
      return v || (quiet(toks) && quietBlock(sub) && quietBlock(chain) ? null : ACTING)
    }
    if (isP(toks[0], '[') && isP(toks[toks.length - 1], ']')) {
      const list = cutAt(toks.slice(1, -1), ',').map((e) => constOf(parse(e), scope, pine, depth + 1))
      return pine === 5 && list.every(Boolean) ? { list } : quiet(toks) ? null : ACTING
    }
    const v = constOf(parse(toks), scope, pine, depth + 1)
    return v || (quiet(toks) ? null : ACTING)
  }
  const chainValue = (toks, sub, chain, scope, pine, depth) => {
    const arms = [{ test: toks.slice(1), sub }, ...chain.map((s) => ({ test: word(s.header[1]) === 'if' ? s.header.slice(2) : null, sub: s.sub || [] }))]
    for (const a of arms) {
      const t = a.test === null ? { b: true } : constOf(parse(a.test), scope, pine, depth + 1)
      if (!t || typeof t.b !== 'boolean') return null
      if (t.b) return blockValue(a.sub, scope, pine, depth + 1)
    }
    return null
  }
  const switchValue = (toks, sub, scope, pine, depth) => {
    const of = toks.length > 1 ? constOf(parse(toks.slice(1)), scope, pine, depth + 1) : { b: true }
    if (!of) return null
    for (const a of sub) {
      const arrow = topAt(a.header || [], (t) => isP(t, '=>'))
      if (arrow < 0) return null
      const t = arrow === 0 ? of : constOf(parse(a.header.slice(0, arrow)), scope, pine, depth + 1)
      if (!t) return null
      if (t.b === of.b && t.n === of.n && t.s === of.s) return blockValue(a.header.length > arrow + 1 ? [{ header: a.header.slice(arrow + 1), sub: a.sub }] : a.sub || [], scope, pine, depth + 1)
    }
    return null
  }
  let depthOfCalls = 0
  const called = (fn, args, scope, pine, depth) => {
    if (!fn || fn.version < 4 || depthOfCalls > 12) return null
    const here = child(root)
    const given = new Map()
    let pos = 0
    for (const a of args) given.set(a.name || (fn.params[pos] || {}).name, a.value), pos += a.name ? 0 : 1
    if (given.size !== args.length || [...given.keys()].some((k) => !fn.params.some((p) => p.name === k))) return null
    for (const p of fn.params) {
      const v = p.typed ? null : given.has(p.name) ? constOf(given.get(p.name), scope, pine, depth + 1) : p.given ? constOf(parse(p.given), root, fn.version, depth + 1) : null
      if (fn.version < 5 && !v) return null
      here.names.set(p.name, v && { ...v, asked: true })
    }
    depthOfCalls += 1
    try {
      const v = blockValue(fn.body, here, fn.version, depth + 1)
      return v && { ...v, asked: undefined }
    } finally { depthOfCalls -= 1 }
  }

  /** The names a list of lines changes where no reading can follow: inside a block of its own, a `var` changed, and before Pine 5 any `:=`. */
  const movedIn = (list, pine) => {
    const out = new Set()
    const kept = new Set()
    const lines = (l, deep) => {
      for (const st of l || []) {
        for (const piece of cutAt(st.header || [], ',')) {
          const w = BLOCKS.has(word(piece[0])) ? null : writeOf(piece)
          if (w && w.op === '=' && !deep && /^varip?$/.test(w.words[0] || '')) w.names.forEach((n) => kept.add(n))
          if (w && w.op !== '=' && (deep || pine < 5)) w.names.forEach((n) => out.add(n))
          if (w && w.op !== '=' && !deep) w.names.forEach((n) => kept.has(n) && out.add(n))
        }
        lines(st.sub, true)
      }
    }
    lines(list, false)
    return out
  }
  const keep = (scope, w, v, moved, pine) => {
    const words = w.words.filter((x) => !/^var$/.test(x))
    if (w.tuple) { w.names.forEach((n, k) => scope.names.set(n, v && v.list && v.list.length === w.names.length && !moved.has(n) ? v.list[k] : null)); return }
    for (const n of w.names) {
      if (w.op === '=') {
        const plain = v && !v.list && !moved.has(n) && words.every((x) => TYPES.has(x))
        scope.names.set(n, !plain ? null : words.includes('float') && isNum(v) ? { ...v, int: false } : v)
      } else {
        let at = scope
        while (at && !at.names.has(n)) at = at.up
        if (!at) continue
        const was = at.names.get(n)
        const now = w.op === ':=' ? v : was && v && isNum(was) && isNum(v) && pine === 5 && ['+=', '-=', '*='].includes(w.op)
          ? numOf(w.op === '+=' ? was.n + v.n : w.op === '-=' ? was.n - v.n : was.n * v.n, was.int && v.int) : null
        at.names.set(n, at === scope && was && now && !now.list && !moved.has(n) ? { ...now, int: was.int && now.int } : null)
      }
    }
  }

  // ── the walk: judge every division, settle every call ──
  const root = child(null)
  const judged = new Map() // the `/` token → its whole quotient, or null
  const written = new Map() // a call's first token → { end, value }
  const judge = (node, scope, pine, parent = null) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach((n) => judge(n, scope, pine, parent)); return }
    if (node.type === 'binary' && node.op === '/' && isP(node.tok, '/')) {
      const [a, b] = [constOf(node.left, scope, pine), constOf(node.right, scope, pine)]
      judged.set(node.tok, whole(a) && whole(b) && b.n !== 0 && versionAt(node.tok, version ?? 1) < 6 ? Math.trunc(a.n / b.n) + 0 : null)
    }
    if (node.type === 'call' && node.endTok && node.tok && word(node.tok) === node.name && !(parent && parent.type === 'offset')) {
      cut = false
      const v = fns.has(node.name) ? constOf(node, scope, pine) : null
      const asked = v && cut ? v : heldRequest(node, scope, pine)
      if (isNum(asked)) { written.set(node.tok, { end: node.endTok, value: asked }); return }
    }
    for (const [k, v] of Object.entries(node)) if (k !== 'tok' && k !== 'endTok' && v && typeof v === 'object') judge(v, scope, pine, node)
  }
  /** `request.security(syminfo.tickerid, "W", 7)`: 7 on every bar (Pine 4 draws none before the first week has closed: `hist-check-951` b21 to b25). */
  const heldRequest = (node, scope, pine) => {
    if (!(pine >= 5) || !/^(request\.)?security$/.test(node.name) || (node.args || []).length !== 3 || node.args.some((a) => a.name)) return null
    const [who, tf, what] = node.args.map((a) => a.value)
    if (who.type !== 'name' || who.name !== 'syminfo.tickerid' || find(scope, who.name) !== null) return null
    if (!(tf.type === 'string' && /^[1-9]?\d*[DWM]$/.test(tf.value))) return null
    const v = constOf(what, scope, pine)
    return isNum(v) ? v : null
  }
  const asksOf = (toks) => {
    const head = word(toks[0])
    if (head === 'for') return topAt(toks, (t) => word(t) === 'in') > 0 ? [toks.slice(topAt(toks, (t) => word(t) === 'in') + 1)]
      : toks.slice(topAt(toks, (t) => isP(t, '=')) + 1).reduce((o, t) => { if (word(t) === 'to' || word(t) === 'by') o.push([]); else o[o.length - 1].push(t); return o }, [[]])
    if (head === 'else') return word(toks[1]) === 'if' ? [toks.slice(2)] : []
    if (BLOCKS.has(head)) return [toks.slice(1)]
    return isP(toks[0], '[') && isP(toks[toks.length - 1], ']') ? cutAt(toks.slice(1, -1), ',') : [toks]
  }
  const worth = (toks) => toks.some((t, i) => isP(t, '/') || (t.kind === 'ident' && isP(toks[i + 1], '(') && (fns.has(String(t.value)) || /^(request\.)?security$/.test(t.value))))
  const walk = (list, scope, inSwitch) => {
    const moved = movedIn(list, list.length ? pineOf((list[0].header || [{}])) : 1)
    for (let i = 0; i < list.length; i += 1) {
      const st = list[i]
      let h = st.header || []
      if (!h.length) continue
      const pine = pineOf(h)
      const first = word(h[0])
      if (['type', 'enum', 'import'].includes(first) && h.length > 1 && !h.some((t) => t.kind === 'punct' && (t.value === '=' || t.value === '('))) continue
      const arrow = topAt(h, (t) => isP(t, '=>'))
      if (arrow >= 0) {
        const inner = child(scope)
        if (inSwitch) { if (worth(h.slice(0, arrow))) judge(parse(h.slice(0, arrow)), scope, pine) } else {
          const open = h.findIndex((t) => isP(t, '('))
          if (open < 0) continue
          for (const p of cutAt(h.slice(open + 1, arrow - 1), ',')) { const eq = p.findIndex((t) => isP(t, '=')); const n = word(p[(eq < 0 ? p.length : eq) - 1]); if (n) inner.names.set(n, null) }
        }
        const said = h.slice(arrow + 1)
        walk(said.length ? [{ header: said, sub: st.sub }] : st.sub || [], inner, false)
        continue
      }
      let end = i + 1
      while (end < list.length && word((list[end].header || [])[0]) === 'else') end += 1
      const pieces = cutAt(h, ',')
      pieces.forEach((piece, p) => {
        if (!piece.length) return
        const w = BLOCKS.has(word(piece[0])) ? null : writeOf(piece)
        const rhs = w ? w.rhs : piece
        if (!rhs.length) return
        const sub = p === pieces.length - 1 ? st.sub || [] : []
        for (const e of asksOf(rhs)) if (worth(e)) judge(parse(e), scope, pine)
        if (sub.length) {
          const inner = child(scope)
          if (word(rhs[0]) === 'for') for (const t of rhs.slice(1, Math.max(topAt(rhs, (x) => isP(x, '=')), topAt(rhs, (x) => word(x) === 'in')))) if (word(t)) inner.names.set(word(t), null)
          walk(sub, inner, word(rhs[0]) === 'switch')
        }
        if (w) { const v = lineValue(rhs, sub, p === pieces.length - 1 ? list.slice(i + 1, end) : [], scope, pine, 0); keep(scope, w, v === ACTING ? null : v, moved, pine) }
      })
    }
  }
  try { walk(stmts, root, false) } catch { return lexed }
  if (!judged.size && !written.size) return lexed

  const out = []
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]
    const call = written.get(t)
    if (call) {
      const { n, int } = call.value
      const size = Math.abs(n)
      const raw = int || !Number.isInteger(size) ? String(size) : `${size}.0`
      const as = (kind, value, more) => ({ ...t, kind, value, ...more })
      if (n < 0) out.push(as('punct', '('), as('punct', '-'), as('number', size, { raw }), as('punct', ')'))
      else out.push(as('number', size, { raw }))
      while (i < tokens.length && tokens[i] !== call.end) i += 1
      continue
    }
    out.push(judged.has(t) ? { ...t, judged: true, ...(judged.get(t) === null ? {} : { quotient: judged.get(t) }) } : t)
  }
  // ⛔ a member's saved settings are found by the script as it was TYPED (`newParamMint`), never by this reading of it
  Object.defineProperty(out, 'unlinked', { value: tokens.unlinked || tokens, enumerable: false })
  return { ...lexed, tokens: out }
}
