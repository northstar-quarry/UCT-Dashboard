// app/src/components/chart/engine/ast/pineUnseenChange.js
//
// ⭐⭐ ENGINE 145 — A CHANGE TO A LIST THAT CLOSES AN `if` AND THAT NO LATER LINE READS IS NOT MADE (Pine 5 and 6).
//
// READ on TradingView (`hist-check-226` to `-228`, `-231` to `-236`, `-238` to `-247`, NYSE:RDDT 1D). The last line of an `if` or of a
// `switch` arm is the value of that block; when nothing takes the value and nothing further down the page reads the
// list, the line is never run. `for v in a` over [1, 2, 3] with `if v == 1` / `a.set(1, 7)` walks 1, 2, 3 (226 a1), and
// 1, 7, 3 when a line further down reads `a`, be it only its size (b1).
//   · POSITION decides, not which change it is: every one read there was skipped (`push`, `insert`, `remove`, `pop`,
//     `clear`, `reverse`, `fill`: 231 a2 to a4, a10 to a14; a map's `put`, a matrix's `set`: m1, x1), and written
//     straight in the loop each was made (231 a1, a17, c1, c2; 227 a3, a5, a6). With a line after it in the block it is
//     made (a8); of two on one line only the last is skipped (a16). Any arm counts (231 a6, a9, a15; 235 b1 to b17).
//   · "FURTHER DOWN": a read above it in the same loop does not count (226 c1, f1; the `if`'s own condition, 233 a1, a2,
//     a4, a5; its own arguments, a6), one below it does (c2), one before the loop does not (d1). The condition of an
//     `else if` it stands under counts (233 a3); so does a `while`'s, read again after the body (f2). A function that
//     reads the list reads it where it is called (233 f1, f2).
//   · ONE LIST UNDER MANY NAMES: an alias (233 c2), a slice (219 h1, 223 l1 to l3), and a copy too (233 c1: the change to
//     the copy was made because the ORIGINAL is read later; 235 c1: nothing reads it, skipped). A list in a record is
//     read by any later read of the record, whichever field (235 h1, h2; 233 h1).
//   · A `var` list or record is read by the next bar (226 e1, 235 h3), except in Pine 6 one given a new list on every bar
//     first (233 and 235 e1, e2: made in 5, skipped in 6). One the function was handed is changed as written (231 b3,
//     b4; 235 h4).
//   · A script function whose only effect is such a change goes with it (g1), unless its value is used (g2). A record
//     in the list changed through its fields is no change to the list (h2). A value that makes a drawing is an effect of
//     its own (227 b3).
//
//   · WHAT THE LOOP IS FOR (`hist-check-238` to `-247`). It is skipped only in a loop that hands on something read later: a
//     name of its outside given a value (244 a2, a3), a second list or a record it changes (a9, a10), or its own value
//     (a17; 246 m). A loop that only draws makes the change (a1, a5 to a8, a11 to a14), as does one whose outside name is
//     read nowhere else (a4; 246 a1, a2, a13) or, where the list is read by place, one whose outside name has nothing to do
//     with it (a15; 246 a8), though in Pine 5 any second list counts (246 a15: skipped in 5, made in 6). It is the loop the
//     change stands in that decides, not one around it (246 a3 to a5, k).
//   · READING A DRAWING (`line.get_y1`, itself or in a script function) in a condition the change stands under, in an arm
//     above it, in the header of its loop or in its own arguments makes it (240 a6 to a8, a15, a16; 242 a12, a13, a24 to
//     a26); in another `if`, in an arm below, through a name or as a `switch`'s subject it does not (240 a9; 242 a21 to
//     a23, a27). No other call in the condition does (242 a11, a14 to a20), nor anything drawn elsewhere in the loop
//     (240 a1 to a5, a10 to a14, a17 to a19; 242 a1 to a10), nor one read around the loop (246 a9, a10).
//
// Outside a loop nothing could tell such a change was skipped, so only changes inside one are looked at.
//
// ⛔ NARROW ON PURPOSE: where a list comes from has to be plain from the lines that name it. Anything else is changed as
// it is written.
import { changesNothing } from './pineUnread.js'
import { COLLECTION_MUTATORS } from './forInRule.js'
import { readFunctionDefs, definitionHeader } from './objectFnInline.js'

const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
const h = { isPunct: isP }
const OPENS = new Set(['(', '[', '{'])
const CLOSES = new Set([')', ']', '}'])
/** A value that MAKES a drawing is an effect of its own (`-227` b3): the change that holds one is made. */
const DRAWS = /^(line|label|box|table|linefill|polyline)\./
/** Read as a method (`ln.get_y1()`), whatever it is called on. */
const GETS = /\.get_(x|x1|x2|y|y1|y2|text|price|left|right|top|bottom|line1|line2)$/
const MAKES = /^(array\.(new(_[a-z]+)?|from)|map\.new|matrix\.new)$/
/** A copy counts as the list it was copied from (233 c1). */
const SAME = /^(array|map|matrix)\.(copy|slice)$/
const HOLDERS = /^(array|map|matrix)\./

/** The first `=`, `:=`, `=>` … of `want` outside every bracket, or -1. */
const topAt = (toks, want) => {
  let depth = 0
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i]
    if (t.kind !== 'punct') continue
    if (OPENS.has(t.value)) depth += 1
    else if (CLOSES.has(t.value)) depth -= 1
    else if (depth === 0 && want.includes(t.value)) return i
  }
  return -1
}
/** The place of the last comma outside every bracket after `from`, or `from`. */
const lastTop = (toks, from) => {
  let depth = 0
  let at = from
  for (let i = from + 1; i < toks.length; i += 1) {
    if (toks[i].kind !== 'punct') continue
    if (OPENS.has(toks[i].value)) depth += 1
    else if (CLOSES.has(toks[i].value)) depth -= 1
    else if (depth === 0 && toks[i].value === ',') at = i
  }
  return at
}
const closeOf = (toks, open) => {
  let depth = 0
  for (let i = open; i < toks.length; i += 1) {
    if (isP(toks[i], '(')) depth += 1
    else if (isP(toks[i], ')')) { depth -= 1; if (!depth) return i }
  }
  return -1
}
const identOf = (t) => (t && t.kind === 'ident' ? String(t.value) : null)
/** Is this the header of a walk (`for v in a`), its value taken (`z = for v in a`, 244 a17) or not? */
const walks = (l) => l.toks.some((t, i) => identOf(t) === 'for' && (i === 0 || isP(l.toks[i - 1], '=') || isP(l.toks[i - 1], ':=')))
  && l.toks.some((t) => identOf(t) === 'in')
const plain = (v) => v !== null && !v.includes('.')

const rootOf = (v) => (v === null ? null : v.split('.')[0])
const GIVES = [':=', '+=', '-=', '*=', '/=', '%=']
/** Is `w` a member that only reads `list` (`list.get`, `list.size`)? */
const readsOf = (w, list, defs) => {
  const member = w.slice(w.lastIndexOf('.') + 1)
  return w === `${list}.${member}` && !COLLECTION_MUTATORS.has(member) && member !== 'put' && !defs.has(member)
}

/** `X.push(…)` or `array.push(X, …)` alone on its line, its arguments changing nothing: the list's name, else null. */
function changedList(toks, defs) {
  const v = identOf(toks[0])
  if (v === null || !isP(toks[1], '(') || closeOf(toks, 1) !== toks.length - 1) return null
  const dot = v.lastIndexOf('.')
  if (dot < 0) return null
  const member = v.slice(dot + 1)
  if (!(COLLECTION_MUTATORS.has(member) || member === 'put') || defs.has(member)) return null
  const byName = HOLDERS.test(v)
  const list = byName ? identOf(toks[2]) : v.slice(0, dot)
  if (list === null || (byName && !(isP(toks[3], ',') || isP(toks[3], ')')))) return null
  for (let i = byName ? 3 : 2; i < toks.length; i += 1) {
    const w = identOf(toks[i])
    if (w === null) continue
    if (w === list) return null
    if (isP(toks[i + 1], '(') && !changesNothing(w) && !readsOf(w, list, defs) && !(w.endsWith('.new') && !DRAWS.test(w))) return null
  }
  return list
}

/** Does this script function do nothing but change the lists it is handed (`q.set(1, 7)`, then a plain value)? */
function onlyChangesItsLists(def, defs) {
  if (!def || def.overloaded) return false
  const params = new Set(def.params.map((p) => p.name))
  return def.body.every((st) => {
    const toks = st.header || []
    if ((st.sub && st.sub.length) || topAt(toks, ['=', ':=', '=>']) >= 0) return false
    const list = changedList(toks, defs)
    if (list !== null) return plain(list) && params.has(list)
    return toks.every((t, i) => !(t.kind === 'ident' && isP(toks[i + 1], '(')) || changesNothing(String(t.value)))
  })
}

/** `f(a, 2)` alone on its line, `f` such a function: the names it is handed, else null. */
function changedByCall(toks, defs) {
  const v = identOf(toks[0])
  if (v === null || !defs.has(v) || !isP(toks[1], '(') || closeOf(toks, 1) !== toks.length - 1) return null
  if (!onlyChangesItsLists(defs.get(v), defs)) return null
  const names = []
  for (let i = 2; i < toks.length - 1; i += 1) {
    const w = identOf(toks[i])
    if (w === null) continue
    if (!plain(w) || isP(toks[i + 1], '(')) return null
    names.push(w)
  }
  return names.length ? names : null
}

/** The names whose list (or record) this right-hand side can be: none when it makes a new one, null when it cannot be told. */
function sourcesOf(toks, defs) {
  const v = identOf(toks[0])
  if (!toks.length) return null
  const q = topAt(toks, ['?'])
  if (q > 0) {
    let depth = 0
    let c = -1
    for (let i = q + 1, open = 0; i < toks.length && c < 0; i += 1) {
      if (toks[i].kind !== 'punct') continue
      if (OPENS.has(toks[i].value)) depth += 1
      else if (CLOSES.has(toks[i].value)) depth -= 1
      else if (depth === 0 && toks[i].value === '?') open += 1
      else if (depth === 0 && toks[i].value === ':') { if (open) open -= 1; else c = i }
    }
    const arms = c < 0 ? [null] : [sourcesOf(toks.slice(q + 1, c), defs), sourcesOf(toks.slice(c + 1), defs)]
    return arms.includes(null) ? null : arms.flat()
  }
  if (v === null) return null
  if (toks.length === 1) return v === 'na' ? [] : [rootOf(v)]
  if (!isP(toks[1], '(') || closeOf(toks, 1) !== toks.length - 1) return null
  if (MAKES.test(v) || v === 'str.split') return []
  if (SAME.test(v)) {
    const of = toks.slice(2, -1)
    const comma = topAt(of, [','])
    return sourcesOf(comma < 0 ? of : of.slice(0, comma), defs)
  }
  const dot = v.lastIndexOf('.')
  const member = v.slice(dot + 1)
  if (dot > 0 && (member === 'slice' || member === 'copy') && !defs.has(member)) return [rootOf(v)]
  if (dot > 0 && member === 'new' && !DRAWS.test(v)) {
    // a record: its lists are the ones it is given
    const out = []
    for (let i = 2, from = 2, depth = 0; i < toks.length; i += 1) {
      const end = i === toks.length - 1
      if (!end && isP(toks[i], ',') && depth === 0) { /* an argument ends here */ } else if (!end) {
        if (toks[i].kind === 'punct') depth += OPENS.has(toks[i].value) ? 1 : (CLOSES.has(toks[i].value) ? -1 : 0)
        continue
      }
      const arg = toks.slice(from + (isP(toks[from + 1], '=') ? 2 : 0), i)
      from = i + 1
      if (!arg.length || !arg.some((t) => t.kind === 'ident')) continue
      const s = sourcesOf(arg, defs)
      if (s === null) return null
      out.push(...s)
    }
    return out
  }
  const def = defs.get(v)
  if (def && !def.overloaded && def.body.length === 1 && !(def.body[0].sub || []).length && toks.length === 3) {
    const b = def.body[0].header || []
    if (MAKES.test(identOf(b[0]) || '') && isP(b[1], '(') && closeOf(b, 1) === b.length - 1) return []
  }
  return null
}

/** The statements TradingView would run: `stmts` with every change to a list that nothing later reads taken out. The
 *  same list comes back when there is none. */
export function withoutUnseenChanges(stmts, version) {
  if (!Array.isArray(stmts) || !(version >= 5)) return stmts
  const defs = readFunctionDefs(stmts, h)
  // one entry per line, down the page: `owner` is the function it stands in (null: the top level)
  const lines = []
  // `closes`: the last line of this list is the value of an `if` or of a `switch` arm
  const walk = (list, owner, loops, closes, blocks) => {
    let arms = []
    for (const [n, st] of (list || []).entries()) {
      const toks = st.header || []
      const isDef = owner === null && !!definitionHeader(toks, h)
      const arrow = isDef ? -1 : topAt(toks, ['=>'])
      const own = isDef ? st : owner
      const word = identOf(toks[0])
      // the part that closes the line: what stands after an arm's arrow, or after the last comma
      const cut = lastTop(toks, arrow)
      const last = arrow >= 0 || (closes && n === list.length - 1)
      // `arms`: the `if` and `else if` lines this `else` stands under
      if (word !== 'else') arms = []
      lines.push({ st, toks, act: last ? toks.slice(cut + 1) : [], cut, owner: own, loops, blocks, word, arms, at: lines.length })
      const line = lines[lines.length - 1]
      arms = [...arms, line]
      const loop = word === 'for' || word === 'while' || toks.some((t, i) => i > 0 && (t.value === 'for' || t.value === 'while') && t.kind === 'ident')
      if (st.sub && st.sub.length) walk(st.sub, own, loop && !isDef ? [...loops, line] : isDef ? [] : loops,
        !loop && !isDef && (word === 'if' || word === 'else' || arrow >= 0), isDef ? [] : [...blocks, line])
    }
  }
  walk(stmts, null, [], false, [])
  const changes = []
  for (const l of lines) {
    if (!l.loops.length || (l.st.sub && l.st.sub.length) || !l.act.length) continue
    const one = changedList(l.act, defs)
    const lists = one !== null ? [one] : changedByCall(l.act, defs)
    if (lists) changes.push({ line: l, lists })
  }
  if (!changes.length) return stmts
  const isChange = new Set(changes.map((c) => c.line))

  /** The names a function gives: its parameters, and what stands left of an `=` in its body. */
  const givenBy = new Map()
  const givenIn = (def) => {
    if (!givenBy.has(def)) {
      const names = new Set()
      for (const l of lines) {
        if (l.owner !== def) continue
        const at = l.st === def ? topAt(l.toks, ['=>']) : topAt(l.toks, ['='])
        for (const t of l.toks.slice(0, Math.max(0, at))) if (identOf(t)) names.add(identOf(t))
      }
      givenBy.set(def, names)
    }
    return givenBy.get(def)
  }
  const reads = (l, group) => l.toks.some((t) => group.has(rootOf(identOf(t))))
  /** The functions that read a list of the script's top level, themselves or through another; null when one may change it. */
  const readersOf = (group) => {
    const by = new Set()
    for (let grew = true; grew;) {
      grew = false
      for (const [name, def] of defs) {
        if (by.has(name)) continue
        for (const l of lines) {
          if (!l.owner || !l.owner.header || identOf(l.owner.header[0]) !== name && !(identOf(l.owner.header[0]) === 'method' && identOf(l.owner.header[1]) === name)) continue
          const own = givenIn(l.owner)
          const hit = l.toks.findIndex((t) => group.has(rootOf(identOf(t))) && !own.has(rootOf(identOf(t))))
          if (hit >= 0) {
            const w = identOf(l.toks[hit])
            const fn = hit >= 2 && isP(l.toks[hit - 1], '(') ? identOf(l.toks[hit - 2]) : null
            const looks = (m) => !COLLECTION_MUTATORS.has(m) && m !== 'put' && m !== 'slice' && m !== 'copy' && !defs.has(m)
            const ok = plain(w) ? fn !== null && HOLDERS.test(fn) && looks(fn.slice(fn.indexOf('.') + 1))
              : isP(l.toks[hit + 1], '(') && looks(w.slice(w.lastIndexOf('.') + 1))
            if (!ok || def.overloaded) return null
          }
          if (hit >= 0 || l.toks.some((t) => by.has(identOf(t)))) { by.add(name); grew = true; break }
        }
      }
    }
    return by
  }
  /** Every name for the lists `name` can be in the function `line` stands in, or null when that cannot be told. */
  const namesOf = (name, line) => {
    const { owner } = line
    const group = new Set([name])
    const fresh = new Set()
    const held = new Set()
    for (let size = 0; size !== group.size;) {
      size = group.size
      for (const l of lines) {
        if (l.owner !== owner || isChange.has(l)) continue
        const overList = walks(l)
        const op = overList || l.st === owner ? -1 : topAt(l.toks, ['=', ':='])
        if (op > 0) {
          const left = l.toks.slice(0, op)
          const target = rootOf(identOf(left[left.length - 1]))
          const src = (l.st.sub || []).length ? null : sourcesOf(l.toks.slice(op + 1), defs)
          if (left.some((t) => group.has(rootOf(identOf(t))))) {
            if (src === null || !group.has(target)) return null
            for (const s of src) group.add(s)
            if (left.some((t) => identOf(t) === 'varip')) return null
            if (left.some((t) => identOf(t) === 'var')) held.add(target)
            else if (isP(l.toks[op], ':=') && !l.blocks.length && l.at < (line.blocks[0] || line).at) fresh.add(target)
            continue
          }
          if (src !== null && src.some((s) => group.has(s))) {
            if (target === null || isP(left[left.length - 1], ']')) return null
            group.add(target)
            continue
          }
        }
        // handed on, whole or as a record's field, anywhere but to a member that reads it, or to a `for … in`
        const calls = []
        for (let i = 0; i < l.toks.length; i += 1) {
          if (isP(l.toks[i], '(')) calls.push({ fn: identOf(l.toks[i - 1]), first: i + 1 })
          else if (isP(l.toks[i], ')')) calls.pop()
          const w = identOf(l.toks[i])
          if (w === null || !group.has(rootOf(w))) continue
          const call = calls[calls.length - 1] || null
          const reader = call !== null && call.fn !== null && HOLDERS.test(call.fn) && !SAME.test(call.fn) && call.first === i
          if (plain(w)) {
            if (!reader && !(overList && identOf(l.toks[i - 1]) === 'in')) return null
          } else if (isP(l.toks[i + 1], '(')) {
            if (/\.(slice|copy)$/.test(w) || defs.has(w.slice(w.lastIndexOf('.') + 1))) return null
          } else if (!reader && call !== null && call.fn !== null
            && (defs.has(call.fn) || HOLDERS.test(call.fn) || /\.(new|push|set|unshift|insert|put|concat)$/.test(call.fn))) return null
        }
      }
    }
    // a `var` keeps its list for the next bar, unless (Pine 6) every bar gives it a new one first
    if ([...held].some((n) => version < 6 || !fresh.has(n))) return null
    // each of them is given its list in this function
    const given = (n) => lines.some((l) => l.owner === owner && l.st !== owner && l.word !== 'for' && !isChange.has(l)
      && topAt(l.toks, ['=']) > 0 && identOf(l.toks[topAt(l.toks, ['=']) - 1]) === n)
    return [...group].every(given) ? group : null
  }

  /** Does this read, make or change a drawing, itself or through a script function? */
  const drawers = new Set()
  // (`label.all.size()` counts drawings and reads none: 242 a20)
  const draws = (toks) => toks.some((t, i) => identOf(t) !== null && isP(toks[i + 1], '(') && !/^\w+\.all\./.test(identOf(t))
    && (DRAWS.test(identOf(t)) || GETS.test(identOf(t)) || drawers.has(identOf(t))))
  for (let size = -1; size !== drawers.size;) {
    size = drawers.size
    for (const l of lines) {
      if (!l.owner || !draws(l.st === l.owner ? l.toks.slice(topAt(l.toks, ['=>']) + 1) : l.toks)) continue
      const n = identOf(l.owner.header[0])
      drawers.add(n === 'method' ? identOf(l.owner.header[1]) : n)
    }
  }
  /** What the innermost loop of `line` hands on that a line outside it reads and that comes from the list. */
  const handsOn = (line, group) => {
    const loop = line.loops[line.loops.length - 1]
    // its own value is taken: by a name, or by the function it ends (244 a17, 246 m)
    if (loop.word !== 'for' && loop.word !== 'while') return true
    if (loop.owner !== null && loop.st === loop.owner.sub[loop.owner.sub.length - 1]) return true
    const inside = lines.filter((l) => l.loops.includes(loop))
    const own = new Set(loop.word === 'for' ? loop.toks.slice(1, Math.max(1, loop.toks.findIndex((t) => t.value === 'in' || t.value === '=')))
      .map(identOf).filter(Boolean) : [])
    const gives = []
    for (const l of inside) {
      if (isChange.has(l) && changedList(l.act, defs) !== null && group.has(rootOf(changedList(l.act, defs)))) continue
      const op = topAt(l.toks, GIVES)
      const made = op < 0 ? topAt(l.toks, ['=']) : -1
      const list = op < 0 && made < 0 ? changedList(l.toks.slice(l.cut + 1), defs) : null
      const target = op > 0 ? rootOf(identOf(l.toks[op - 1])) : made > 0 ? identOf(l.toks[made - 1]) : list && rootOf(list)
      if (!target) continue
      if (made > 0) own.add(target)
      gives.push({ target, l, list: list !== null, from: list ? l.toks : l.toks.slice((op > 0 ? op : made) + 1) })
    }
    // what comes from the list: every name whose value or whose condition reads it, or reads such a name
    const from = new Set(group)
    const uses = (toks) => toks.some((t) => from.has(rootOf(identOf(t))))
    const all = loop.toks.some((t) => identOf(t) === 'in') && uses(loop.toks)
    for (let size = 0; !all && size !== from.size;) {
      size = from.size
      for (const g of gives) if (uses(g.from) || g.l.blocks.some((b) => b.loops.includes(loop) && uses(b.toks))) from.add(g.target)
    }
    return gives.some(({ target, list }) => {
      if (own.has(target) || group.has(target) || !(all || from.has(target) || (list && version < 6))) return false
      const by = line.owner === null ? readersOf(new Set([target])) : new Set()
      return by === null || lines.some((l) => {
        if (l === loop || l.loops.includes(loop) || l.owner !== line.owner) return false
        const op = topAt(l.toks, ['=', ':='])
        return l.toks.some((t, i) => i !== op - 1 && (rootOf(identOf(t)) === target || by.has(identOf(t))))
      })
    })
  }
  /** Is a drawing read on the way to this change? */
  const pastADrawing = (line) => line.blocks.slice(line.blocks.indexOf(line.loops[line.loops.length - 1]))
    .some((l) => (l.word !== 'switch' && draws(l.toks)) || l.arms.some((a) => draws(a.toks))) || draws(line.toks)

  const gone = new Set()
  for (const { line, lists } of changes) {
    const groups = lists.map((n) => namesOf(rootOf(n), line))
    // a name handed to such a function that is no list of this function's own (a number, say) keeps the call
    if (groups.some((g) => g === null)) continue
    const group = new Set(groups.flatMap((g) => [...g]))
    const readers = line.owner === null ? readersOf(group) : new Set()
    if (readers === null) continue
    const sees = (l) => reads(l, group) || l.toks.some((t) => readers.has(identOf(t)))
    const later = lines.some((l) => l.at > line.at && l.owner === line.owner && !isChange.has(l) && sees(l))
    const again = line.loops.some((l) => !walks(l) && sees(l))
      || line.blocks.some((l) => l.word === 'else' && sees(l))
    if (!later && !again && !pastADrawing(line) && handsOn(line, group)) gone.add(line.st)
  }
  if (!gone.size) return stmts
  const cutOf = new Map(lines.map((l) => [l.st, l.cut]))
  const rebuilt = (list) => list.map((st) => {
    if (gone.has(st)) {
      const at = cutOf.get(st)
      const na = { ...st.header[at + 1], kind: 'ident', value: 'na' }
      return { ...st, header: [...st.header.slice(0, at + 1), na] }
    }
    if (!st.sub || !st.sub.length) return st
    const sub = rebuilt(st.sub)
    return sub.every((s, i) => s === st.sub[i]) ? st : { ...st, sub }
  })
  return rebuilt(stmts)
}
