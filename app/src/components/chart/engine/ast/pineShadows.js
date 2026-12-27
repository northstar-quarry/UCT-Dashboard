// app/src/components/chart/engine/ast/pineShadows.js
//
// ⭐⭐⭐ ENGINE 157 — A LINE THAT DECLARES ITS OWN `g` AND READS THE SCRIPT'S.
//
//     g = close
//     count() =>
//         g = nz(g[1]) + 1      <- a new `g`, made from yesterday's close
//         g
//
// A name is declared once its line has run, so what the line reads is the `g` declared outside the function, or outside the `if`: `g[1]` is that one's
// past (`hist-check-682` version 5, `-683` version 6: p1, p2, p7, p8, p9 and p10, 694 of 694 days). ⚰️ Both engines read the new variable's own past,
// and drew a count of the bars, with no word, on every day.
//
// The new variable takes a name of its own here, on the script's tokens and before either engine sees them, and so does every later read of it in its
// block. The declaring line keeps the outer name on its right.
//
// ⛔ ONLY WHERE THE LINE READS THE NAME IT DECLARES. Any other shadow is a scope's plain business, and both engines keep scopes.
// ⛔ ONLY FROM VERSION 5. TradingView refuses the line in version 4 ("Undeclared identifier"), and versions 1 and 2 mean the variable's own past by it.
// ⛔ NEVER A FUNCTION'S OWN PARAMETER: `f(x) =>` / `x = …` is "already defined" in every version. Nor a name declared twice in one block.

const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
const isIdent = (t) => !!t && t.kind === 'ident'
const OPENERS = new Set(['if', 'else', 'for', 'while', 'switch', 'import', 'export', 'type', 'enum', 'method', 'return'])

/** Does this token read `name`: the word, or a field or a method of it (`name.size`)? */
const reads = (t, name) => isIdent(t) && (t.value === name || t.value.startsWith(`${name}.`))

/** Where each line of the script starts: a token first on its line and outside every bracket. */
function lineStarts(tokens) {
  const starts = []
  let depth = 0
  tokens.forEach((t, k) => {
    if (depth === 0 && (k === 0 || tokens[k - 1].line !== t.line)) starts.push(k)
    if (isP(t, '(') || isP(t, '[')) depth += 1
    else if (isP(t, ')') || isP(t, ']')) depth = Math.max(0, depth - 1)
  })
  return starts
}

/** The names a line declares and where its value begins (`[a, b] = …`, `var float x = …`), or null: `{ at: [token places], eq }`. */
function declaredBy(tokens, from) {
  if (isIdent(tokens[from]) && OPENERS.has(tokens[from].value)) return null
  if (isP(tokens[from], '[')) {
    const at = []
    let k = from + 1
    for (; k < tokens.length && !isP(tokens[k], ']'); k += 1) {
      if (isIdent(tokens[k])) at.push(k)
      else if (!isP(tokens[k], ',')) return null
    }
    return isP(tokens[k + 1], '=') ? { at, eq: k + 1 } : null
  }
  // words of a type and of a kind before the name: `var float x`, `array<float> x`, `float[] x`
  let k = from
  while (k < tokens.length && tokens[k].line === tokens[from].line && !isP(tokens[k], '=')) {
    if (!isIdent(tokens[k]) && !isP(tokens[k], '[') && !isP(tokens[k], ']')) return null
    k += 1
  }
  return isP(tokens[k], '=') && k > from && isIdent(tokens[k - 1]) && !tokens[k - 1].value.includes('.') ? { at: [k - 1], eq: k } : null
}

/** Is `name` declared outside the block of line `n`, above it? A parameter of the function around it, a loop's own name, or a second declaration in
 *  the same block: not this module's business. */
function declaredOutside(tokens, starts, n, name) {
  const own = tokens[starts[n]].column
  let column = own
  for (let j = n - 1; j >= 0; j -= 1) {
    const from = starts[j]
    const c = tokens[from].column
    if (c > column) continue
    if (c < column) {
      // the line this block hangs from
      column = c
      for (let k = from; k < starts[j + 1]; k += 1) {
        if (isP(tokens[k], '=>') && tokens.slice(from + 1, k).some((t) => isIdent(t) && t.value === name)) return false
      }
      if (isIdent(tokens[from]) && tokens[from].value === 'for' && tokens.slice(from + 1, starts[j + 1]).some((t, i, all) => isIdent(t) && t.value === name
        && (isP(all[i + 1], '=') || isP(all[i + 1], ']') || isP(all[i + 1], ',') || (isIdent(all[i + 1]) && all[i + 1].value === 'in')))) return false
      if (OPENERS.has(tokens[from].value)) continue
    }
    const d = declaredBy(tokens, from)
    if (d && d.at.some((k) => tokens[k].value === name)) return c < own
  }
  return false
}

/** The script's tokens with each such variable under a name of its own; the same array where there is none. */
export function ownNamesForShadows(tokens, version) {
  if (!(Number(version) >= 5)) return tokens
  let out = tokens
  const starts = lineStarts(tokens)
  let used = null
  for (let n = 1; n < starts.length; n += 1) {
    const from = starts[n]
    if (!(out[from].column > 1)) continue
    const d = declaredBy(out, from)
    if (!d) continue
    // the line's value: the rest of the line, and what hangs from it (`x = if up`)
    let end = n + 1
    while (end < starts.length && out[starts[end]].column > out[from].column) end += 1
    const stop = end < starts.length ? starts[end] : out.length
    for (const at of d.at) {
      const name = out[at].value
      const own = (k) => reads(out[k], name) && !(out[k].value === name && (isP(out[k + 1], '(') || isP(out[k + 1], '=')))
      let read = false
      for (let k = d.eq + 1; k < stop && !read; k += 1) read = own(k)
      if (!read || !declaredOutside(out, starts, n, name)) continue
      used = used || new Set(tokens.filter(isIdent).map((t) => t.value.split('.')[0]))
      let i = 2
      while (used.has(`${name}__own${i}`)) i += 1
      const fresh = `${name}__own${i}`
      used.add(fresh)
      if (out === tokens) out = tokens.slice()
      const rename = (k) => { out[k] = { ...out[k], value: fresh + out[k].value.slice(name.length) } }
      rename(at)
      for (let j = end; j < starts.length && out[starts[j]].column >= out[from].column; j += 1) {
        const last = j + 1 < starts.length ? starts[j + 1] : out.length
        const declares = declaredBy(out, starts[j])
        for (let k = starts[j]; k < last; k += 1) {
          const named = isP(out[k + 1], '=') && !(declares && declares.eq === k + 1)
          if (reads(out[k], name) && !named && !(out[k].value === name && isP(out[k + 1], '('))) rename(k)
        }
      }
    }
  }
  return out
}
