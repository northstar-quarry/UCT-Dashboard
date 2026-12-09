// app/src/lib/reloadHolds.js — "a reload now would lose something": the one place the quiet reload asks (lib/quietReload.js).
//
// A page left open all week keeps the JS it loaded; the quiet reload applies a new build when nobody would notice. It
// must never cost a member work, so every piece of state a reload would lose says so HERE, in one of two ways:
//   • holdReload(reason) while the work is open; the returned release ends the hold (idempotent);
//   • addReloadCheck(fn): a predicate asked at the moment of the decision (`fn()` returns a reason string, or a falsy
//     value for "nothing open"). For state that already lives in a module store.
// A check that throws HOLDS (fail closed: a broken check must never let a reload through).
//
// Tiny and dependency-free on purpose: editors import it statically; the quiet reload itself is a lazy chunk.

const _holds = new Map()          // token -> reason
const _checks = new Set()
let _next = 1

/** Hold every automatic reload while `reason` is open. Returns the release (call it once the work is saved or gone). */
export function holdReload(reason) {
  const token = _next++
  _holds.set(token, String(reason || 'unsaved work'))
  return () => { _holds.delete(token) }
}

/** Ask `fn` at every reload decision: a reason string holds the reload. Returns the unsubscribe. */
export function addReloadCheck(fn) {
  if (typeof fn !== 'function') return () => {}
  _checks.add(fn)
  return () => { _checks.delete(fn) }
}

/** Every reason a reload must wait right now (empty: nothing would be lost by the registered sources). Never throws. */
export function reloadHolds() {
  const out = [..._holds.values()]
  for (const fn of _checks) {
    try {
      const r = fn()
      if (r) out.push(typeof r === 'string' ? r : 'unsaved work')
    } catch {
      out.push('a check that failed')
    }
  }
  return out
}

/** Tests only. */
export function __resetReloadHoldsForTests() { _holds.clear(); _checks.clear() }
