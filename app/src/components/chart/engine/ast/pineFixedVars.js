// app/src/components/chart/engine/ast/pineFixedVars.js
//
// ⭐⭐ ENGINE 154 — A `var` THAT IS WRITTEN ONCE, AS A LITERAL, IS THAT LITERAL (`var msg = "Broke {0}"`, `var color up = #26a69a`). Kept from
// the first bar or written on each, it is the same value on every bar; as a `var` it was a value no reader could take as fixed, so a
// text pattern, a length or a colour written that way stopped the script. ⛔ Only a literal: `var x = close` is bar 0's close.

const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
const isLiteral = (t) => t.kind === 'number' || t.kind === 'string' || t.kind === 'colour'
  || (t.kind === 'ident' && (t.value === 'true' || t.value === 'false' || /^color\.(?!new$|rgb$|from_gradient$|[rgbt]$)\w+$/.test(t.value)))
/** ⭐ ENGINE 159 — and what the chart is, the same on every bar (`var string ticker = syminfo.tickerid`, `var id = syminfo.prefix + ":" + syminfo.ticker`). */
const isOfTheChart = (t) => t.kind === 'ident' && /^(syminfo\.(tickerid|ticker|prefix|root|currency|basecurrency|type)|timeframe\.period)$/.test(t.value)

/** Statements in, statements out: `var` taken off each such line, and every other line as it was. */
export function withoutFixedVars(stmts) {
  const written = new Set()
  const asked = new Set()
  const note = (list) => {
    for (const st of list || []) {
      const h = [...(st.header || []), ...(st.body || [])]
      h.forEach((t, i) => {
        // (a symbol kept in a `var` that no reader answers leaves only its own lines empty, where the same text written out stops the script;
        // the chart's own is always answered)
        if (t.kind === 'ident' && isP(h[i - 1], '(') && h[i - 2] && /(^|\.)security(_lower_tf)?$/.test(String(h[i - 2].value))) asked.add(t.value)
        if (t.kind === 'ident' && h[i + 1] && h[i + 1].kind === 'punct' && /^([-+*/%]|:)=$/.test(h[i + 1].value)) written.add(t.value)
      })
      note(st.sub)
    }
  }
  note(stmts)
  let any = false
  const one = (st) => {
    const h = st.header || []
    const sub = st.sub ? { sub: st.sub.map(one) } : {}
    const eq = h[0] && h[0].kind === 'ident' && h[0].value === 'var' ? h.findIndex((t) => isP(t, '=')) : -1
    const right = eq > 1 ? h.slice(eq + 1) : []
    const own = right.length === 1 && right[0].value === 'syminfo.tickerid'
    const fixed = right.length > 0 && !written.has(h[eq - 1].value) && (own || !asked.has(h[eq - 1].value)) && !(st.sub && st.sub.length) && h.slice(1, eq).every((t) => t.kind === 'ident' && !t.typeArgs)
      && (right.every((t, i) => (i % 2 ? isP(t, '+') : t.kind === 'string' || isOfTheChart(t))) || (right.length === 1 && isLiteral(right[0]))
        || (right.length === 2 && isP(right[0], '-') && right[1].kind === 'number'))
    if (!fixed) return { ...st, ...sub }
    any = true
    return { ...st, header: h.slice(1), ...sub }
  }
  const out = (stmts || []).map(one)
  return any ? out : stmts
}
