// app/src/components/chart/engine/runtime/taintLists.js
//
// ─── ⭐⭐ START-TAINT, PART 4b — A LIST OF THE LAST N VALUES FORGETS ─────────────────────────────────────────────────
//
//     var float[] ranges = array.new_float(0)
//     if sessionOver
//         array.push(ranges, hi - lo)
//         if array.size(ranges) > n
//             array.shift(ranges)
//
// `docs/pine/START-TAINT.md`: a container is one tag, joined on every write, so this list was T for ever, and "the average
// range of the last n sessions" with it. It is not: it starts empty and only ever grows here, by one, and is cut back to n at
// once, so it never holds more than n values, whatever the start. Once n known values in a row were pushed it holds those and
// nothing else. (Before that it may hold older ones, and stays T.)
//
// ⛔ THE ARGUMENT NEEDS EVERY WRITE TO SUCH A LIST TO BE ONE OF THESE. A write to another list is another list's only where the code
// says so: the container it is handed comes straight from a slot that only ever names containers made there (`otherList`). A
// write whose container cannot be read off the code that way, anywhere, and no list is read as a list of the last n. ⛔ And n the same on every bar: a literal or an input, handed to a function or
// not. A list that did not start empty is not one either (`knownList`, decided when it is made).
// ⛔ A PURE MODULE over the lowered program, like `taintCfg.js`.
import { OP } from './program.js'
import { ARRAY_FNS } from './collections.js'

/** One instruction that puts one value on the stack and reads none from it. */
const PUSHES_ONE = new Set([OP.CONST, OP.READ_COLUMN, OP.READ_SERIES, OP.READ_CLOCK, OP.LOAD_LOCAL, OP.LOAD_PERSIST,
  OP.LOAD_GLOBAL_LOCAL, OP.LOAD_GLOBAL_PERSIST])

/** How many values an instruction takes to leave exactly one (the ones an argument is written with), or null. */
const TAKES = new Map([...[...PUSHES_ONE, OP.READ_HIST, OP.READ_SERIES_HIST, OP.READ_HIST_SLOT, OP.SESSION].map((o) => [o, 0]),
  ...[OP.NEG, OP.NOT, OP.READ_HIST_DYN, OP.READ_SERIES_HIST_DYN].map((o) => [o, 1]),
  ...[OP.ADD, OP.SUB, OP.MUL, OP.DIV, OP.LT, OP.GT, OP.LE, OP.GE, OP.EQ, OP.NE, OP.AND, OP.OR, OP.READ_HIST_SLOT_DYN].map((o) => [o, 2]),
  [OP.SELECT, 3]])
const MAKES_A_LIST = /^array\.(new(_\w+)?|from|copy)$/

/**
 * The `if array.size(x) > n` branches that cut such a list, by pc: `Map<pc, {slot, n: {op, a}}>`, empty where the program writes
 * a container any other way.
 * @param {object} program a lowered program
 * @param {ArrayLike<*>} constColumns per column, is it one number on every bar
 */
export function cappedLists(program, constColumns) {
  const out = new Map()
  const { code, arrayOps = [], functions = [], callSites = [] } = program
  const len = code.length / 3
  const op = (pc) => (pc >= 0 && pc < len ? code[pc * 3] : -1)
  const a = (pc) => code[pc * 3 + 1]
  const calls = (pc, fn) => op(pc) === OP.ARRAY && arrayOps[a(pc)].fn === fn
  const constant = (pc) => op(pc) === OP.CONST || (op(pc) === OP.READ_COLUMN && !!constColumns[a(pc)])
  // the body an instruction is in, and the slots it stores to
  const bodyOf = (pc) => { let f = -1; functions.forEach((g, i) => { if (pc >= g.entry && (f < 0 || g.entry > functions[f].entry)) f = i }); return f }
  const stores = (kind, f, slot) => {
    let n = 0
    for (let pc = 0; pc < len; pc += 1) if (op(pc) === kind && a(pc) === slot && bodyOf(pc) === f) n += 1
    return n
  }
  /** Is a function's parameter one number on every bar: never assigned, and a constant at every call? */
  const constantParam = (f, slot) => {
    const g = functions[f]
    if (!g || slot >= g.params || stores(OP.STORE_LOCAL, f, slot)) return false
    let seen = 0
    for (let pc = 0; pc < len; pc += 1) {
      if (op(pc) !== OP.CALL || a(pc) !== f) continue
      seen += 1
      // its argument is the instruction that many before the call, when each one after it is a single push
      for (let k = g.params - 1; k > slot; k -= 1) if (!PUSHES_ONE.has(op(pc - (g.params - k)))) return false
      if (!constant(pc - (g.params - slot))) return false
    }
    return seen > 0 && callSites.length > 0
  }
  const arity = (pc) => code[pc * 3 + 2]
  const jumps = new Set()
  for (let pc = 0; pc < len; pc += 1) {
    if (op(pc) === OP.JUMP || op(pc) === OP.JUMP_IF_FALSE) jumps.add(a(pc))
    if (op(pc) === OP.JUMP_IF_INIT) jumps.add(arity(pc))
  }
  /** The instruction before the one value that `pc` finishes, or -1 when the code between is not one straight expression. */
  const before = (pc, depth = 0) => {
    if (pc < 0 || depth > 200 || jumps.has(pc + 1)) return -1
    const k = op(pc) === OP.POINTWISE || op(pc) === OP.TEXT || op(pc) === OP.COLOUR ? arity(pc)
      : op(pc) === OP.ARRAY ? (ARRAY_FNS[arrayOps[a(pc)].fn].returns === 'void' ? undefined : arity(pc)) : TAKES.get(op(pc))
    if (k === undefined) return -1
    let at = pc - 1
    for (let i = 0; i < k; i += 1) { at = before(at, depth + 1); if (at < 0) return -1 }
    return at
  }
  /** Does the write at `pc` go to a container of a slot that is none of `lists` and only ever names one made where it is stored? */
  const otherList = (pc, lists) => {
    let at = pc - 1
    for (let i = 0; i < arity(pc) - 1; i += 1) { if (jumps.has(at + 1)) return false; at = before(at); if (at < 0) return false }
    const global = op(at) === OP.LOAD_GLOBAL_LOCAL || op(at) === OP.LOAD_GLOBAL_PERSIST
    const persist = op(at) === OP.LOAD_PERSIST || op(at) === OP.LOAD_GLOBAL_PERSIST
    if (!persist && op(at) !== OP.LOAD_LOCAL && op(at) !== OP.LOAD_GLOBAL_LOCAL) return false
    const f = global ? -1 : bodyOf(at)
    const slot = a(at)
    if (persist && lists.has(`${f}:${slot}`)) return false
    if (!persist && f >= 0 && slot < functions[f].params) return false
    let made = 0
    for (let q = 1; q < len; q += 1) {
      if (op(q) !== (persist ? OP.STORE_PERSIST : OP.STORE_LOCAL) || a(q) !== slot || bodyOf(q) !== f) continue
      if (op(q - 1) !== OP.ARRAY || !MAKES_A_LIST.test(arrayOps[a(q - 1)].fn)) return false
      made += 1
    }
    return made > 0
  }
  const used = new Set()
  const lists = new Set()
  for (let p = 5; p < len; p += 1) {
    if (op(p) !== OP.JUMP_IF_FALSE || op(p - 1) !== OP.GT || !calls(p - 3, 'array.size') || !calls(p - 5, 'array.push')) continue
    if (op(p - 4) !== OP.LOAD_PERSIST || op(p + 1) !== OP.LOAD_PERSIST || a(p + 1) !== a(p - 4)) continue
    if (!calls(p + 2, 'array.shift') || op(p + 3) !== OP.DROP || a(p) !== p + 4) continue
    const slot = a(p - 4)
    const f = bodyOf(p)
    const n = p - 2
    if (!constant(n) && !(op(n) === OP.LOAD_LOCAL && constantParam(f, a(n)))) continue
    if (stores(OP.STORE_PERSIST, f, slot) !== 1) continue
    used.add(p - 5); used.add(p + 2); lists.add(`${f}:${slot}`)
    out.set(p, Object.freeze({ slot, n: Object.freeze({ op: op(n), a: a(n) }) }))
  }
  for (let pc = 0; pc < len; pc += 1) {
    if (op(pc) === OP.ARRAY && ARRAY_FNS[arrayOps[a(pc)].fn].writes !== 'none' && !used.has(pc) && !otherList(pc, lists)) return new Map()
  }
  return out
}

/** The test of such a branch, its condition not known: does the run stand aside (no region opens)? The list is C once its last
 *  n values were known pushes: whether the cut ran or not, those are what is left. */
export function cappedTest(S, pc, pb, lb, bar) {
  const cap = S.caps.get(pc)
  if (!cap) return false
  const list = S.persist[pb + cap.slot]
  const known = S.known.get(list)
  if (known === undefined || S.lastPush !== list) return false
  const n = cap.n.op === OP.CONST ? S.consts[cap.n.a] : cap.n.op === OP.READ_COLUMN ? S.columns[cap.n.a][bar] : S.locals[lb + cap.n.a]
  if (!Number.isInteger(n) || n < 1) return false
  if (known >= n) S.boxes.set(list, 0)
  return true
}
