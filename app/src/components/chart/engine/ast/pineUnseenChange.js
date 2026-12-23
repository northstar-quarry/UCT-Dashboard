// app/src/components/chart/engine/ast/pineUnseenChange.js
//
// ⭐⭐ ENGINE 145 — A CHANGE TO A LIST THAT CLOSES AN `if` AND THAT NO LATER LINE READS IS NOT MADE (Pine 5 and 6).
//
// READ on TradingView (`hist-check-226` to `-228`, `-231`, `-232`, NYSE:RDDT 1D). The last line of an `if` or of a
// `switch` arm is the value of that block; when nothing takes the value and nothing further down the page reads the
// list, the line is never run. `for v in a` over [1, 2, 3] with `if v == 1` / `a.set(1, 7)` walks 1, 2, 3 (226 a1), and
// 1, 7, 3 when a line further down reads `a`, be it only its size (b1).
//   · POSITION decides, not which change it is: every one read there was skipped (`push`, `insert`, `remove`, `pop`,
//     `clear`, `reverse`, `fill`: 231 a2 to a4, a10 to a14; a map's `put`, a matrix's `set`: m1, x1), and written
//     straight in the loop each was made (231 a1, a17, c1, c2; 227 a3, a5, a6). With a line after it in the block it is
//     made (a8); of two on one line only the last is skipped (a16); an `else`, an inner `if` or an arm is the same (a6,
//     a9, a15).
//   · "FURTHER DOWN": a read above it in the same loop does not count (226 c1, f1), one below it does (c2), one before
//     the loop does not (d1). A `while` reads its condition again after the body, so that counts (f2). A `var` list is
//     read by the next bar (e1).
//   · A script function whose only effect is such a change goes with it (g1), unless its value is used (g2). A record
//     in the list changed through its fields is no change to the list (h2). A value that makes a drawing is an effect of
//     its own (227 b3). Slices of one list are one list here (219 h1, 223 l1 to l3 and m1 to m3).
//   · A list the function was handed (231 b4), or an `array.copy` of one (b3), is changed as written.
//
// Outside a loop nothing could tell such a change was skipped, so only changes inside one are looked at.
//
// ⛔ NARROW ON PURPOSE: the list is one this same function (or the script's top level) made for itself on this bar, with
// a name nothing gives a second value, and that no other code is handed. Anything else is changed as it is written.
import { changesNothing } from './pineUnread.js'
import { COLLECTION_MUTATORS } from './forInRule.js'
import { readFunctionDefs, definitionHeader } from './objectFnInline.js'

const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
const h = { isPunct: isP }
const OPENS = new Set(['(', '[', '{'])
const CLOSES = new Set([')', ']', '}'])
/** A value that MAKES a drawing is an effect of its own (`-227` b3): the change that holds one is made. */
const DRAWS = /^(line|label|box|table|linefill|polyline)\./
const MAKES = /^(array\.(new(_[a-z]+)?|from)|map\.new|matrix\.new)$/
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
const plain = (v) => v !== null && !v.includes('.')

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
  if (!plain(list) || (byName && !(isP(toks[3], ',') || isP(toks[3], ')')))) return null
  for (let i = byName ? 3 : 2; i < toks.length; i += 1) {
    const w = identOf(toks[i])
    if (w === null) continue
    if (w === list || w.startsWith(`${list}.`)) return null
    if (isP(toks[i + 1], '(') && !changesNothing(w) && !(w.endsWith('.new') && !DRAWS.test(w))) return null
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
    if (list !== null) return params.has(list)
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

/** Does this right-hand side make a new list, or look at one (`Y.slice(…)`)? `{ of }` names the one it looks at. */
function madeList(toks, defs) {
  const v = identOf(toks[0])
  if (v === null || !isP(toks[1], '(') || closeOf(toks, 1) !== toks.length - 1) return null
  if (MAKES.test(v)) return { of: null }
  if (v === 'array.slice') return plain(identOf(toks[2])) ? { of: identOf(toks[2]) } : null
  const dot = v.lastIndexOf('.')
  if (dot > 0 && plain(v.slice(0, dot)) && !defs.has(v.slice(dot + 1))) {
    if (v.endsWith('.slice')) return { of: v.slice(0, dot) }
  }
  const def = defs.get(v)
  if (def && !def.overloaded && def.body.length === 1 && !(def.body[0].sub || []).length && toks.length === 3) {
    const b = def.body[0].header || []
    if (MAKES.test(identOf(b[0]) || '') && isP(b[1], '(') && closeOf(b, 1) === b.length - 1) return { of: null }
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
  const walk = (list, owner, loops, closes) => {
    for (const [n, st] of (list || []).entries()) {
      const toks = st.header || []
      const isDef = owner === null && !!definitionHeader(toks, h)
      const arrow = isDef ? -1 : topAt(toks, ['=>'])
      const own = isDef ? st : owner
      const word = identOf(toks[0])
      // the part that closes the line: what stands after an arm's arrow, or after the last comma
      const cut = lastTop(toks, arrow)
      const last = arrow >= 0 || (closes && n === list.length - 1)
      lines.push({ st, toks, act: last ? toks.slice(cut + 1) : [], cut, owner: own, loops, word, at: lines.length })
      const loop = word === 'for' || word === 'while' || toks.some((t, i) => i > 0 && (t.value === 'for' || t.value === 'while') && t.kind === 'ident')
      if (st.sub && st.sub.length) walk(st.sub, own, loop && !isDef ? [...loops, lines[lines.length - 1]] : isDef ? [] : loops, !loop && !isDef && (word === 'if' || word === 'else' || arrow >= 0))
    }
  }
  walk(stmts, null, [], false)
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
  /** Every name for the lists `name` can be in this function, or null when that cannot be told. */
  const namesOf = (name, owner) => {
    const group = new Set([name])
    for (let grew = true; grew;) {
      grew = false
      for (const l of lines) {
        if (l.owner !== owner) {
          // a function may read a list of the script's top level; a function's own list is seen nowhere else
          const own = owner === null ? givenIn(l.owner) : null
          if (own && l.toks.some((t) => { const n = (identOf(t) || '').split('.')[0]; return group.has(n) && !own.has(n) })) return null
          continue
        }
        if (isChange.has(l)) continue
        const op = topAt(l.toks, ['=', ':='])
        const overList = l.word === 'for' && l.toks.some((t) => identOf(t) === 'in')
        if (op > 0 && !overList) {
          const left = l.toks.slice(0, op)
          const right = l.toks.slice(op + 1)
          const target = identOf(left[left.length - 1])
          if (left.some((t) => group.has((identOf(t) || '').split('.')[0]))) {
            // the name is given once, by a plain line that makes a list or looks at another
            if (isP(l.toks[op], ':=') || !group.has(target) || left.some((t) => /^var(ip)?$/.test(identOf(t) || ''))) return null
            const made = madeList(right, defs)
            if (!made) return null
            if (made.of !== null && !group.has(made.of)) { group.add(made.of); grew = true }
            continue
          }
          const made = madeList(right, defs)
          if (made && made.of !== null && group.has(made.of)) {
            if (!plain(target) || isP(l.toks[op], ':=') || left.some((t) => /^var(ip)?$/.test(identOf(t) || ''))) return null
            group.add(target); grew = true
            continue
          }
        }
        // handed on by its bare name anywhere but to a member of `array` that reads or changes it, or to a `for … in`
        for (let i = 0; i < l.toks.length; i += 1) {
          const w = identOf(l.toks[i])
          if (w === null) continue
          if (group.has(w)) {
            const fn = i >= 2 && isP(l.toks[i - 1], '(') ? identOf(l.toks[i - 2]) : null
            const reads = fn !== null && HOLDERS.test(fn) && fn !== 'array.slice'
            if (!reads && !(overList && identOf(l.toks[i - 1]) === 'in')) return null
          } else if (w.endsWith('.slice') && group.has(w.slice(0, -6))) return null
        }
      }
    }
    // each of them is made in this function
    const made = (n) => lines.some((l) => l.owner === owner && !isChange.has(l) && topAt(l.toks, ['=']) > 0
      && identOf(l.toks[topAt(l.toks, ['=']) - 1]) === n && l.word !== 'for')
    return [...group].every(made) ? group : null
  }

  const readsAny = (toks, group) => toks.some((t) => group.has((identOf(t) || '').split('.')[0]))
  const gone = new Set()
  for (const { line, lists } of changes) {
    const groups = lists.map((n) => namesOf(n, line.owner))
    // a name handed to such a function that is no list of this function's own (a number, say) keeps the call
    if (groups.some((g) => g === null)) continue
    const group = new Set(groups.flatMap((g) => [...g]))
    const later = lines.some((l) => l.at > line.at && l.owner === line.owner && !isChange.has(l) && readsAny(l.toks, group))
    const again = line.loops.some((l) => !(l.word === 'for' && l.toks.some((t) => identOf(t) === 'in')) && readsAny(l.toks, group))
    if (!later && !again) gone.add(line.st)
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
