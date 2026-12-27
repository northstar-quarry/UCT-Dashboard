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

export function withSplitLines(stmts) {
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
        const sub = walk(st.sub)
        if (sub === st.sub) return [st]
        changed = true
        return [{ ...st, sub }]
      }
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
