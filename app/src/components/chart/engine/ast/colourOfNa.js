// app/src/components/chart/engine/ast/colourOfNa.js
//
// A COLOUR THAT IS `na`, GIVEN A TRANSPARENCY (`color.new(x, 50)`), as TradingView computes it (`hist-check-102` to `-105`):
//   * it is BLACK at that transparency, and it is painted;
//   * in v6 alone, an `na` WRITTEN OUT there (`na`, `color(na)`, `color.new(na, …)`) stays `na`. So does one handed to a parameter
//     written without a type, or held by a name written without a type (102 b2, 105 a5); a `color c` parameter makes it black
//     again (105 a4). Which of a function's calls that is depends on the call, so both lanes stop at such a script line by name.
//
// This module answers which parameters and names those are, from the script's own tokens.
const is = (t, v) => !!t && t.value === v && t.kind !== 'string' && t.kind !== 'ident'
const word = (t) => (t && t.kind === 'ident' ? String(t.value) : null)

/** The arguments of the `(` at `open`, each a token list, and where it closes; null for one never closed. */
function argsAt(toks, open) {
  const args = [[]]
  let depth = 0
  for (let i = open + 1; i < toks.length; i += 1) {
    const t = toks[i]
    if (depth === 0 && is(t, ')')) return { args: args[0].length ? args : [], close: i }
    if (is(t, '(') || is(t, '[')) depth += 1
    else if (is(t, ')') || is(t, ']')) depth -= 1
    if (depth === 0 && is(t, ',')) args.push([])
    else if (t.kind !== 'newline') args[args.length - 1].push(t)
  }
  return null
}
/** `na` or `color(na)`, written out and nothing more. */
const isWrittenNa = (a) => (a.length === 1 && word(a[0]) === 'na')
  || (a.length === 4 && word(a[0]) === 'color' && is(a[1], '(') && word(a[2]) === 'na')

/** `{at, held, typed}`: per function, the untyped parameters that reach `color.new` as its colour; every parameter and name that holds a
 *  written `na` there; and whether a parameter written with its type is handed one (a lane that puts the argument in place of the
 *  parameter cannot tell that black from the written `na`). */
export function writtenNaColours(toks) {
  const at = new Map()
  const held = new Set()
  let typed = false
  if (!toks.some((t) => word(t) === 'color.new') || !toks.some((t) => word(t) === 'na')) return { at, held, typed }
  const defs = []
  for (let i = 0; i + 1 < toks.length; i += 1) {
    const head = word(toks[i]) && is(toks[i + 1], '(') ? argsAt(toks, i + 1) : null
    if (!head || !is(toks[head.close + 1], '=>')) continue
    // the body: the rest of the line, and every line that starts further right than the name
    let to = head.close + 2
    while (to < toks.length && !(toks[to].line > toks[head.close].line && toks[to].column <= toks[i].column && word(toks[to]))) to += 1
    // a parameter written with its type is black like any other colour, so only a lone name counts
    defs.push({ name: word(toks[i]), params: head.args.map((a) => (a.length === 1 || is(a[1], '=') ? word(a[0]) : null)),
      coloured: head.args.map((a) => a.some((t, i) => word(t) === 'color' && a[i + 1] && a[i + 1].kind === 'ident')), also: new Map(), from: head.close + 2, to })
  }
  for (let moved = true; moved;) {
    moved = false
    for (const d of defs) {
      const mine = at.get(d.name) || new Set()
      const names = new Map(d.params.map((p, q) => [p, q]).filter(([p]) => p))
      for (let k = d.from; k < d.to; k += 1) {
        // `d = c`: a second name for the parameter
        if (is(toks[k + 1], '=') && names.has(word(toks[k + 2])) && !(toks[k + 3] && toks[k + 3].line === toks[k].line && toks[k + 3].kind !== 'newline')) {
          names.set(word(toks[k]), names.get(word(toks[k + 2])))
          d.also.set(word(toks[k]), names.get(word(toks[k + 2])))
        }
        const of = word(toks[k]) === 'color.new' ? new Set([0]) : at.get(word(toks[k]))
        const call = of && is(toks[k + 1], '(') ? argsAt(toks, k + 1) : null
        if (!call) continue
        for (const p of of) {
          const a = call.args[p]
          const q = a && a.length === 1 ? names.get(word(a[0])) : undefined
          if (q !== undefined && !mine.has(q)) { mine.add(q); moved = true }
        }
      }
      if (mine.size) at.set(d.name, mine)
    }
  }
  for (let k = 0; k + 1 < toks.length; k += 1) {
    const mine = at.get(word(toks[k])) || new Set()
    const def = is(toks[k + 1], '(') ? defs.find((d) => d.name === word(toks[k])) : null
    const call = def ? argsAt(toks, k + 1) : null
    if (call) {
      const { params, also, coloured } = def
      call.args.forEach((a, i) => {
        // (the function's own header reads the same way: `color c = na` is a written `na` too)
        const eq = a.findIndex((t) => is(t, '='))
        const q = eq === 1 ? params.indexOf(word(a[0])) : i
        if (!isWrittenNa(a.slice(eq + 1))) return
        if (mine.has(q)) for (const n of [params[q], ...[...also].filter(([, p]) => p === q).map(([x]) => x)]) held.add(n)
        if (coloured[q < 0 ? i : q]) typed = true
      })
    }
    // `x = color(na)`, no type, never assigned again
    if (word(toks[k]) && !(toks[k - 1] && toks[k - 1].kind === 'ident' && toks[k - 1].line === toks[k].line) && is(toks[k + 1], '=')
      && isWrittenNa(toks.slice(k + 2, k + 6)) && !toks.some((t, i) => word(t) === word(toks[k]) && is(toks[i + 1], ':='))) held.add(word(toks[k]))
  }
  return { at, held, typed }
}
