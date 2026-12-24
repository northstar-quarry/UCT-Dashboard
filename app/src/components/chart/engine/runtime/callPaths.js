// app/src/components/chart/engine/runtime/callPaths.js
//
// ⭐⭐⭐ A FUNCTION'S MEMORY BELONGS TO THE WHOLE PATH OF CALLS THAT REACHED IT.
//
// MEASURED (`hist-check-111`, `hist-check-112`, RDDT 1D, 2026-12-23). With `c(m) => g(close * m)` and a `var` in `g`,
// TradingView's `c(1)` and `c(2)` each keep their own sum: c(2) is twice c(1) on every bar, one level down or two, for a
// `var`, a past value and `ta.ema`; a call in a loop is ONE path however often it runs; and a line a helper keeps
// (`line.delete(line.new(…)[1])`) is kept once per path (8 lines for four calls of a function that draws two).
// ⚰️ State here was one block per WRITTEN call, so the one call of `g` inside `c` was shared by every call of `c`: the
// two sums ran into each other, and three-linear-regression-channels held 53 lines where TradingView holds 7.
//
// ⭐ HOW. A call names an entry of the call table; an entry owns the state of one path. Where a function that reaches
// state is called a second time, its inner calls get a second block of entries, and the outer call's entry says where
// that block starts (`callBase`): the run adds it to the call's own number. Compiled code does not change, and a script
// with one path per call keeps the table, and so the program, it had.

/** The most entries one script's table may hold: each may own a `var`, a ring and a window. */
export const MAX_CALL_PATHS = 4096

/** Every call site written in this function's own body, in order. */
function sitesIn(fn, callKind) {
  const out = new Set()
  const seen = new Set()
  const stack = [fn.body, fn.result]
  while (stack.length) {
    const n = stack.pop()
    if (!n || typeof n !== 'object' || seen.has(n)) continue
    seen.add(n)
    if (n.kind === callKind && Number.isInteger(n.site)) out.add(n.site)
    for (const v of Array.isArray(n) ? n : Object.values(n)) if (v && typeof v === 'object') stack.push(v)
  }
  return [...out].sort((a, b) => a - b)
}

/** Give each path its own entry, in place. `ownsState(fn)` says whether a call of `fn` keeps anything of its own.
 *  @returns {boolean} false when the script has more paths than `MAX_CALL_PATHS` */
export function separateCallPaths(functions, callSites, callKind, ownsState) {
  if (callSites.length < 2) return true
  const inner = functions.map((f) => sitesIn(f, callKind))
  const memo = new Array(functions.length).fill(null)
  // does a call of this function reach state, its own or a callee's?
  const reaches = (f) => {
    if (memo[f] === null) {
      memo[f] = false   // (Pine has no recursion: this only stops a malformed table from looping)
      memo[f] = ownsState(functions[f]) || inner[f].some((s) => reaches(callSites[s].fn))
    }
    return memo[f]
  }
  const written = new Set(inner.flat())
  const claimed = new Set()
  const work = callSites.map((_, i) => i).filter((i) => !written.has(i)).reverse()
  while (work.length) {
    const entry = callSites[work.pop()]
    const f = entry.fn
    const mine = inner[f]
    if (!mine.some((s) => reaches(callSites[s].fn))) continue
    if (!claimed.has(f)) {
      // the first path keeps the entries the calls were written with
      claimed.add(f)
      for (const s of [...mine].reverse()) work.push(s)
      continue
    }
    const lo = mine[0]
    const hi = mine[mine.length - 1]
    const start = callSites.length
    if (start + hi - lo + 1 > MAX_CALL_PATHS) return false
    entry.callBase = start - lo
    for (let s = lo; s <= hi; s += 1) {
      const { fn, at } = callSites[s]
      // a number between two of its calls that belongs to another function's: never called through this block
      callSites.push(mine.includes(s) ? { fn, at } : { fn, at, idle: true })
    }
    for (const s of [...mine].reverse()) work.push(start + s - lo)
  }
  return true
}
