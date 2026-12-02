// ⭐ (2026-12-02, flip misses: every click on a row that is not the next one found no hidden layer on it) A ROW THE
// POINTER RESTS ON IS WHERE THE NEXT CLICK LANDS. After `delay` ms on one row it is named (`publish(center, sym)`) for
// the charts showing the list's selection; a pointer crossing rows names none (the dwell restarts per row), and the
// selected row is never named. The name is SOFT (neighborFrames.publishHoverNext): no layer moves urgently for it.
// ⛔ ONLY A POINTER THAT MOVED NAMES A ROW (review of #3704, F2). `move(sym, x, y)` is the one way in, and it arms only
//    when the coordinates differ from the last ones seen: a list that re-sorts, scrolls under a parked pointer or unmounts
//    a virtual row raises enter / move events at the SAME coordinates, and those name nothing.
// ⛔ A NAMED ROW TAKES A HIDDEN LAYER, so it is given back:
//   - `leave()`: `forget` ms after the pointer left the rows without entering another, the name is withdrawn
//     (`publish(center, null)`)
//   - `quiet(ms)`: an arrow key walks the list. Nothing is named for `ms`, a pending dwell is dropped and a name already
//     given is withdrawn.
//   - `cancel()` (the list unmounts): the same, at once.

/**
 * @param {{publish: (center: string, sym: string|null) => void, center: () => string|null, delay: number, forget?: number, now?: () => number}} o
 * @returns {{move: (sym: string, x: number, y: number) => void, leave: () => void, quiet: (ms: number) => void, cancel: () => void}}
 */
export function createHoverNext({ publish, center, delay, forget = 400, now = () => Date.now() }) {
  let timer = 0
  let gone = 0
  let at = null
  let named = null      // { center, sym }: what was published and not yet withdrawn
  let quietUntil = 0
  let px = null
  let py = null
  const stop = () => { if (timer) clearTimeout(timer); timer = 0; at = null }
  const stay = () => { if (gone) clearTimeout(gone); gone = 0 }
  const withdraw = () => { const n = named; named = null; if (n) publish(n.center, null) }
  return {
    move(sym, x, y) {
      const same = x === px && y === py
      px = x; py = y
      if (same || !Number.isFinite(x) || !Number.isFinite(y)) return   // no pointer moved: the row moved under it
      stay()
      if (!sym || now() < quietUntil) { stop(); return }
      if (at === sym || (named && named.sym === sym)) return           // still on the row it rests on
      stop()
      at = sym
      timer = setTimeout(() => {
        timer = 0
        const c = center()
        const s = at
        at = null
        if (!c || !s || String(s).toUpperCase() === String(c).toUpperCase()) return
        named = { center: c, sym: s }
        publish(c, s)
      }, delay)
    },
    leave() {
      stop(); stay()
      if (named) gone = setTimeout(() => { gone = 0; withdraw() }, forget)
    },
    quiet(ms) { quietUntil = now() + ms; stop(); stay(); withdraw() },
    cancel() { stop(); stay(); withdraw() },
  }
}
