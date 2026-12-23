// app/src/components/chart/engine/ast/pineUnread.js
//
// ⭐⭐ A VALUE NOTHING READS IS NEVER COMPUTED (Pine 5 and 6), as TradingView compiles it.
//
// MEASURED (RDDT 1D, 2026-12-23):
//   · hist-check-93: `u1 = r[-1 on some bars]`, `u2 = high[…]`, `u3 = ta.highest(na)`, a chain `u5 = u1 + u2`, none of
//     them read: the script runs. The same reads PLOTTED stop it (hist-check-89 RE10008, hist-check-91 RE10003);
//   · hist-check-94: so does a `var` that is only ever reassigned, and one reassigned inside an `if`;
//   · hist-check-96: so does an unread `array.get` past the end of its list;
//   · hist-check-97: an unread value whose call CHANGES something is still computed (a push and a pop both happen);
//   · hist-check-95: a value a function hands back is computed, whether or not the caller reads that part of it.
// ⚰️ We computed all of them, so a script TradingView draws stopped here on its first bar (order-flow-market-structure,
// and every importer of TFlab/OrderBlockRefiner_TradingFinder/2: ict-setup-02, smart-money-setup-07).
//
// ⛔ NARROW ON PURPOSE. A statement is dropped only when it is one line, binds one plain name, and every call in it is
// known to change nothing (`changesNothing`). A script's own function, a method call, an input, a request, a drawing or
// a plot is never dropped, and neither is the last line of a function (its result). Names are matched by spelling over
// the whole script: one read of the spelling anywhere, in any scope, keeps every statement that writes it.
import { isPurePineCall } from './barConstant.js'

const LISTS_READ = new Set(['get', 'size', 'first', 'last', 'max', 'min', 'avg', 'sum', 'median', 'mode', 'stdev', 'variance',
  'range', 'indexof', 'lastindexof', 'includes', 'from', 'new_float', 'new_int', 'new_bool', 'new_string', 'new_color'])
const BLOCK_WORDS = new Set(['if', 'else', 'for', 'while', 'switch', 'type', 'enum', 'method', 'export', 'import', 'return'])
const COMPOUND = new Set(['+=', '-=', '*=', '/=', '%='])
const OPENS = new Set(['(', '[', '{'])
const CLOSES = new Set([')', ']', '}'])

/** Does this built-in call only read (no list, drawing, order or message is changed by it)? */
export const changesNothing = (name) => isPurePineCall(name) || name.startsWith('ta.')
  || (name.startsWith('array.') && LISTS_READ.has(name.slice(6)))

const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
const baseOf = (t) => String(t.value).split('.')[0]

/** A one-line binding whose removal could change nothing but the name it binds: `{ name, reads }`, else null. */
function droppable(st) {
  const toks = st.header || []
  // ⛔ a `varip` is not measured: it stays
  if (toks.length && toks[0].value === 'varip') return null
  if ((st.sub && st.sub.length) || !toks.length || toks[0].kind !== 'ident' || BLOCK_WORDS.has(toks[0].value)) return null
  let depth = 0
  let op = -1
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i]
    if (t.kind !== 'punct') continue
    if (OPENS.has(t.value)) depth += 1
    else if (CLOSES.has(t.value)) depth -= 1
    else if (t.value === '=>' || t.value === '.' || (t.value === ',' && depth === 0)) return null
    else if (depth === 0 && (t.value === '=' || t.value === ':=' || COMPOUND.has(t.value))) {
      if (op >= 0) return null
      op = i
    }
  }
  if (op < 1 || op === toks.length - 1) return null
  const target = toks.slice(0, op)
  if (target.some((t) => t.kind !== 'ident')) return null
  const name = String(target[op - 1].value)
  if (name.includes('.')) return null
  const reads = []
  for (let i = op + 1; i < toks.length; i += 1) {
    if (toks[i].kind !== 'ident') continue
    if (BLOCK_WORDS.has(toks[i].value)) return null
    if (isP(toks[i + 1], '(')) { if (!changesNothing(String(toks[i].value))) return null } else reads.push(baseOf(toks[i]))
  }
  // ⛔ a definition that reads itself does not compile there (`x = nz(x[1])`): it stays, and is refused by name
  if (toks[op].value === '=' && reads.includes(name)) return null
  return { name, reads, declares: toks[op].value === '=' }
}

/** Every name a line gives: left of its `=` or `=>` (a function's own names, a tuple's), or the loop variable of a `for`. */
function namesGiven(stmts, into = new Set()) {
  for (const st of stmts) {
    const toks = st.header || []
    const at = toks.findIndex((t) => t.kind === 'punct' && (t.value === '=' || t.value === '=>'))
    for (const t of toks.slice(0, at < 0 ? 0 : at)) if (t.kind === 'ident') into.add(String(t.value))
    if (st.sub && st.sub.length) namesGiven(st.sub, into)
  }
  return into
}

/** The statements TradingView would run: `stmts` without the ones that bind a value nothing reads. The same list comes
 *  back when there are none. @param {object[]} stmts @param {number|null} version the script's Pine version */
export function withoutUnread(stmts, version) {
  if (!Array.isArray(stmts) || !(version >= 5)) return stmts
  const found = new Map()            // statement -> { name, reads }
  const alive = new Set()
  const given = namesGiven(stmts)
  const enums = new Set(stmts.filter((st) => st.header && st.header[0] && st.header[0].value === 'enum' && st.header[1]).map((st) => String(st.header[1].value)))
  // `keepLast`: the list's last line is its value (a function's body, or any block inside one).
  // `own`: inside a function, the names that function gives
  const walk = (list, keepLast, own) => {
    list.forEach((st, i) => {
      let d = keepLast && i === list.length - 1 ? null : droppable(st)
      // ⛔ nor does a write to a name no line gives (`x := 1` alone)
      if (d && !d.declares && !given.has(d.name)) d = null
      // ⛔ nor a function's write to a name of the script's (`g := x` in `f(x) =>`), nor an enum's member given to another
      // type (`float m = E.a`): a line that reads an enum stays, and its types are checked
      if (d && !d.declares && own && !own.has(d.name)) d = null
      if (d && d.reads.some((r) => enums.has(r))) d = null
      if (d) found.set(st, d)
      else for (const t of st.header || []) if (t.kind === 'ident') alive.add(baseOf(t))
      if (st.sub && st.sub.length) {
        const w = st.header && st.header[0] ? st.header[0].value : null
        const fn = !own && (st.header || []).some((t) => isP(t, '=>'))
        walk(st.sub, keepLast || !(w === 'if' || w === 'else'), fn ? namesGiven([st]) : own)
      }
    })
  }
  walk(stmts, false, null)
  if (!found.size) return stmts
  for (let grew = true; grew;) {
    grew = false
    for (const [st, d] of found) {
      if (!alive.has(d.name)) continue
      found.delete(st)
      for (const r of d.reads) alive.add(r)
      grew = true
    }
  }
  if (!found.size) return stmts
  // a block left with no line keeps its place: its chain (`else`) is read by position
  const rebuilt = (list) => {
    const out = []
    for (const st of list) {
      if (found.has(st)) continue
      if (!st.sub || !st.sub.length) { out.push(st); continue }
      const sub = rebuilt(st.sub)
      // ⛔ (engine 144) `c ? label.new(…) : na` in front of a dropped last line is not the block's last line: it runs only as that
      // one (`hist-check-108` a1, a2, a5), so the dropped line keeps its place
      const last = st.sub[st.sub.length - 1]
      if (sub.length && found.has(last) && isBareChoice(sub[sub.length - 1])) sub.push(nothing(last))
      out.push(sub.length === st.sub.length && sub.every((s, i) => s === st.sub[i]) ? st
        : { ...st, sub: sub.length ? sub : [nothing(st.sub[0])] })
    }
    return out
  }
  return rebuilt(stmts)
}

/** `c ? a : b` on a line of its own, its value given to nothing */
const isBareChoice = (st) => (st.header || []).some((t) => isP(t, '?')) && !(st.header || []).some((t) => t.kind === 'punct' && (t.value === '=' || t.value === ':=' || t.value === '=>' || COMPOUND.has(t.value)))

/** a line that does nothing, standing where `st` stood */
const nothing = (st) => ({ ...st, header: [{ ...st.header[0], kind: 'ident', value: 'na' }], sub: [] })
