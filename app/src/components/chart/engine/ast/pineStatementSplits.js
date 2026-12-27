// app/src/components/chart/engine/ast/pineStatementSplits.js
//
// ⭐⭐ ENGINE 154 — A LINE WRITTEN AS THE TWO IT STANDS FOR, before anything is lowered.
//
//   `kept.push(up ? line.new(…) : na)`  →  `made = up ? line.new(…) : na`, then `kept.push(made)`
//       a drawing made in one arm is served where it is the whole value of a name (`hist-check-108`); the push of one is that name
//       pushed. READ: `hist-check-620` a1, a2: the list grows on every pass and the line is made only where the arm is taken.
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

export function withSplitLines(stmts) {
  let seq = 0
  const walk = (list) => {
    let changed = false
    const out = (list || []).flatMap((st) => {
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
