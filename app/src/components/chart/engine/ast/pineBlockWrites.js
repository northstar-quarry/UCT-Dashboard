// app/src/components/chart/engine/ast/pineBlockWrites.js
//
// ⭐ ENGINE 155 — `x *= switch` / `total += if …`: a name changed by what a block gives. The block is worked out first, under a name no
// script can write, and the change is made with it on the line after: `v = switch …` / `x *= v`. Statements in, statements out; the same
// ones where none is written so.
const CHANGES = new Set(['+=', '-=', '*=', '/=', '%='])
const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
const word = (st) => { const t = ((st && st.header) || [])[0]; return t && t.kind === 'ident' ? t.value : null }

export function withBlockWrites(stmts) {
  let any = false
  const walk = (list) => {
    const out = []
    const after = []       // the change itself, held until the block's last `else`
    ;(list || []).forEach((st0, i) => {
      if (after.length && word(st0) !== 'else') out.push(after.pop())
      const sub = st0.sub && st0.sub.length ? walk(st0.sub) : st0.sub
      const st = sub === st0.sub ? st0 : { ...st0, sub }
      const h = st.header || []
      if (h.length > 2 && h[0].kind === 'ident' && h[1].kind === 'punct' && CHANGES.has(h[1].value) && sub && sub.length
        && h[2].kind === 'ident' && (h[2].value === 'switch' || h[2].value === 'if')) {
        any = true
        const name = { ...h[0], value: `block value ${h[0].index}` }
        out.push({ ...st, header: [name, { ...h[1], value: '=' }, ...h.slice(2)] })
        after.push({ header: [{ ...h[0], index: h[0].index + 0.5 }, h[1], { ...h[2], value: name.value }], sub: [] })
      } else out.push(st)
      if (i === list.length - 1 && after.length) out.push(after.pop())
    })
    return out.length === list.length && out.every((s, k) => s === list[k]) ? list : out
  }
  const made = walk(stmts || [])
  return any ? made : stmts
}
