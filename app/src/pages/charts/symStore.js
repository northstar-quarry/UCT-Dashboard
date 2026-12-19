// app/src/pages/charts/symStore.js
//
// ⭐ (2026-12-18, lever 2 S3) ONE COLOUR GROUP'S SYMBOL, AS A STORE A LIST CAN FOLLOW WITHOUT RENDERING. WatchlistWidget hands
// its list the group's symbol this way (ChartsSymContext `symStore`), so the context's value stays the same object across a
// switch and the 5,000-line Watchlists body does not run for one: the list's selection store (watchlist/listSelection.js)
// follows it, and only the two rows whose selection flipped and the selection's effects render.
// `set` tells the listeners only when the symbol changed (synchronously: a listener sets React state in the setter's lane).

/** `{ get, set, subscribe }` holding `sym`. */
export function createSymStore(sym = null) {
  let cur = sym
  const subs = new Set()
  return {
    get: () => cur,
    set(next) {
      if (next === cur) return
      cur = next
      for (const f of [...subs]) f()
    },
    subscribe(cb) { subs.add(cb); return () => { subs.delete(cb) } },
  }
}
