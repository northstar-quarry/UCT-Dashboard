// app/src/components/chart/engine/ast/pineRecordCopies.js
//
// ⭐⭐ ENGINE 154 — A COPY OF A RECORD THAT IS WORKED OUT (`Zone.copy(zones.get(j))`, `zones.last().copy()`). A copy is a new record whose
// every field is the original's, so the original is read once per field: right for a name, wrong for a value that is made or taken
// (`zones.pop().copy()` would pop once per field). Such a copy is handed to a function of the type's own, written here from its
// declaration, which reads the value once: `copyOf_Zone(Zone r) => Zone.new(r.top, r.bot)`. READ: `hist-check-616` b1..b5.

const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
export const recordCopyName = (type) => `${type}__copied`

/** Does a line copy something other than a bare name? */
const copiesWorkedOut = (h) => h.some((t, i) => t.kind === 'ident' && /(^|\.)copy$/.test(String(t.value)) && isP(h[i + 1], '(')
  && (isP(h[i - 1], ')') || isP(h[i - 1], ']') || isP(h[i - 1], '.') || (h[i + 2] && h[i + 2].kind === 'ident' && !isP(h[i + 3], ')'))))

/** Statements in, statements out: below each `type`, its copying function, where the script copies a worked-out record. */
export function withRecordCopies(stmts, typesOf) {
  const any = (list) => (list || []).some((st) => copiesWorkedOut([...(st.header || []), ...(st.body || [])]) || any(st.sub))
  const isType = (st) => { const h = st.header || []; const at = h[0] && h[0].value === 'export' ? 1 : 0; return h[at] && h[at].kind === 'ident' && h[at].value === 'type' && h[at + 1] && h[at + 1].kind === 'ident' ? h[at + 1] : null }
  if (!any(stmts) || !stmts.some(isType)) return stmts
  const types = typesOf(stmts)
  return stmts.flatMap((st) => {
    const tok = isType(st)
    const spec = tok && types.get(tok.value)
    if (!spec || !spec.fields || !spec.fields.length) return [st]
    const id = (value) => ({ ...tok, kind: 'ident', value })
    const p = (value) => ({ ...tok, kind: 'punct', value })
    const args = spec.fields.flatMap((f, k) => [...(k ? [p(',')] : []), id(`r.${f.name}`)])
    return [st, { header: [id(recordCopyName(tok.value)), p('('), id(tok.value), id('r'), p(')'), p('=>'), id(`${tok.value}.new`), p('('), ...args, p(')')], body: [], sub: [] }]
  })
}

/** ⭐ ENGINE 154 — the script's own method on a yes/no written out (`true.pick(high, low)`, `hist-check-617` b1, b3) is `pick(true, high, low)`. */
export function withLiteralReceivers(stmts) {
  const methods = new Set()
  const find = (list) => (list || []).forEach((st) => {
    const h = st.header || []
    const at = h.findIndex((t, i) => i < 2 && t.kind === 'ident' && t.value === 'method')
    if (at >= 0 && h[at + 1]) methods.add(h[at + 1].value)
    find(st.sub)
  })
  find(stmts)
  if (!methods.size) return stmts
  const own = (t) => { const m = t.kind === 'ident' && /^(true|false)\.(\w+)$/.exec(String(t.value)); return m && methods.has(m[2]) ? m : null }
  const line = (toks) => (toks || []).flatMap((t, i, all) => {
    const m = isP(all[i + 1], '(') ? own(t) : null
    if (m) return [{ ...t, value: m[2] }]
    const before = i > 0 && isP(t, '(') ? own(all[i - 1]) : null
    if (!before) return [t]
    return [t, { ...all[i - 1], value: before[1] }, ...(isP(all[i + 1], ')') ? [] : [{ ...t, value: ',' }])]
  })
  const one = (st) => ({ ...st, header: line(st.header), ...(st.body ? { body: line(st.body) } : {}), ...(st.sub ? { sub: st.sub.map(one) } : {}) })
  return stmts.map(one)
}
