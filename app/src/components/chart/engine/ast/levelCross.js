/** ⭐⭐ ENGINE 139 — A LEVEL THAT IS TAKEN AWAY ONLY WHERE IT IS CROSSED.
 *
 *      var float top = na
 *      if not na(ph)
 *          top := ph
 *      if show and not na(top) and ta.crossover(close, top)
 *          line.new(…)
 *          top := na
 *
 *  From Pine v6 the right side of `and` runs only where the left holds, so the crossover's "one bar before" is its own
 *  previous RUN, not the previous bar. The fast lane keeps the bar's. Here the two are the same answer on every bar, and
 *  this module says so from the source:
 *
 *    · bar i-1 ran it → the previous run IS the previous bar;
 *    · it did not → `top` was `na` there (the rest of the left side never changes), so the bar's reading compares with
 *      `na`: no cross. The previous run k is the one after which `top` became `na`, and it became `na` only inside the
 *      `if` this very crossover opened. So at k the price was already past the level: no cross either;
 *    · there is no previous run → no cross, and the bar's reading compares with `na` again.
 *
 *  The level must be SET above the test: the call kept the level it was handed, the fast lane reads the one the bar ended with.
 *  A two-sided `ta.cross` is NOT the same (past the level at k, before the new one at i, reads as a cross) and is not asked.
 *  ⛔ FAIL CLOSED: one write to the level this reader does not recognise, and the answer is no: the bar-by-bar engine
 *  draws the script, exact but slower. Rail: `runtime/__tests__/levelCross.test.js`. */

const PRICES = new Set(['open', 'high', 'low', 'close'])
const CROSSES = new Set(['ta.crossover', 'ta.crossunder'])
const text = (toks) => toks.map((t) => t.value).join(' ')

/** The conjuncts of a condition's tokens, or null where it is more than a plain chain of `and`. */
function conjunctsOf(toks) {
  const out = [[]]
  let depth = 0
  for (const t of toks) {
    if (t.kind === 'punct' && (t.value === '(' || t.value === '[')) depth += 1
    if (t.kind === 'punct' && (t.value === ')' || t.value === ']')) depth -= 1
    if (depth === 0 && t.kind === 'ident' && t.value === 'and') { out.push([]); continue }
    if (depth === 0 && (t.value === 'or' || t.value === '?' || t.value === ',' || t.value === '=>' || t.value === ':=')) return null
    out[out.length - 1].push(t)
  }
  return depth === 0 && out.every((c) => c.length) ? out : null
}

/** What this script's lines say about the levels it crosses. `tokens`: `lexPine(source).tokens`. */
export function levelCrossFacts(tokens) {
  const lines = []
  for (const t of tokens || []) {
    if (!lines.length || lines[lines.length - 1].no !== t.line) lines.push({ no: t.line, toks: [] })
    lines[lines.length - 1].toks.push(t)
  }
  const at = new Map(lines.map((l, i) => [l.no, i]))
  const top = (l) => l.toks[0].column === 1

  /** Every place a name is given a value: `{line, op}`; a parameter, a loop's name, a tuple's part and a `varip` give null. */
  const memo = new Map()
  const writesTo = (name) => {
    if (memo.has(name)) return memo.get(name)
    let out = []
    for (let i = 0; i < lines.length && out; i += 1) {
      const { toks } = lines[i]
      let depth = 0
      const arrow = toks.some((t) => t.value === '=>')
      for (let j = 0; j < toks.length; j += 1) {
        const t = toks[j]
        if (t.kind === 'punct' && (t.value === '(' || t.value === '[')) depth += 1
        if (t.kind === 'punct' && (t.value === ')' || t.value === ']')) depth -= 1
        if (t.kind !== 'ident' || t.value !== name) continue
        const next = toks[j + 1] && toks[j + 1].value
        if (arrow || (toks[j - 1] && toks[j - 1].value === 'for') || (depth > 0 && toks[0].value === '[')) { out = null; break }
        if (depth === 0 && (next === '=' || /^(:|\+|-|\*|\/|%)=$/.test(String(next)))) {
          if (toks.some((x) => x.value === 'varip')) { out = null; break }
          out.push({ i, j, op: next })
        }
      }
    }
    memo.set(name, out)
    return out
  }

  /** The conjuncts of the top-level statement on line `i`: `if <test>` or `[type] name = <test>`, on one line. */
  const testOf = (i) => {
    const l = lines[i]
    if (!l || !top(l)) return null
    const next = lines[i + 1]
    if (l.toks[0].value === 'if') return next && next.toks[0].column === 5 ? { on: null, parts: conjunctsOf(l.toks.slice(1)) } : null
    const eq = l.toks.findIndex((t) => t.value === '=')
    if (eq < 1 || eq > 2 || (next && !top(next))) return null
    const on = l.toks[eq - 1].value
    const w = writesTo(on)
    return w && w.length === 1 ? { on, parts: conjunctsOf(l.toks.slice(eq + 1)) } : null
  }

  /** Is `cross(price, level)`, written on line `no` behind `not na(level)`, the same number by bars and by runs? */
  const same = (no, cross, level) => {
    if (!CROSSES.has(cross)) return false
    const here = testOf(at.get(no))
    if (!here || !here.parts) return false
    const calls = here.parts.filter((c) => c[0].value === cross && c.some((t) => t.value === level))
    if (calls.length !== 1 || !here.parts.some((c) => text(c) === `not na ( ${level} )`)) return false
    const writes = writesTo(level)
    if (!writes || !writes.length) return false
    const [born, ...later] = writes
    const decl = lines[born.i]
    if (born.op !== '=' || !top(decl) || decl.toks[0].value !== 'var' || text(decl.toks.slice(born.j + 2)) !== 'na') return false
    return later.every((w) => {
      const { toks } = lines[w.i]
      if (w.op !== ':=' || w.j !== 0 || toks.length !== 3 || toks[0].column !== 5) return false
      let h = w.i - 1
      while (h >= 0 && !top(lines[h])) h -= 1
      if (h < 0 || lines[h].toks[0].value !== 'if') return false
      const guard = testOf(h)
      if (!guard || !guard.parts) return false
      const value = toks[2].value
      if (value === 'na') return lines[h].no === no || (here.on !== null && guard.parts.some((c) => text(c) === here.on))
      if (w.i > at.get(no)) return false      // set below the test: the call saw the older level, the bar's reading this one
      if (PRICES.has(value)) return !writesTo(value) || writesTo(value).length === 0
      const from = writesTo(value)
      return !!from && from.length === 1 && from[0].op === '=' && top(lines[from[0].i])
        && guard.parts.some((c) => text(c) === `not na ( ${value} )`)
    })
  }
  return { same }
}

/** The parse node `<left> and cross(price, level)`: `{cross, level, price}`, or null. */
export function levelCrossOf(node) {
  const call = node && node.right
  if (!call || call.type !== 'call' || !CROSSES.has(call.name) || !call.tok || !Array.isArray(call.args) || call.args.length !== 2) return null
  if (call.args.some((a) => !a || a.name)) return null
  const left = []
  const open = (n) => { if (n && n.type === 'binary' && n.op === 'and') { open(n.left); open(n.right) } else left.push(n) }
  open(node.left)
  const asked = new Set(left.filter((n) => n && n.type === 'unary' && n.op === 'not' && n.arg && n.arg.type === 'call' && n.arg.name === 'na'
    && n.arg.args.length === 1 && n.arg.args[0].value.type === 'name').map((n) => n.arg.args[0].value.name))
  const [a, b] = call.args.map((x) => x.value)
  for (const [level, price] of [[b, a], [a, b]]) if (level.type === 'name' && asked.has(level.name)) return { cross: call.name, level: level.name, price, line: call.tok.line }
  return null
}
