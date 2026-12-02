// ⭐ (2026-12-02, flip misses: the first press of a walk, and every click on a row that is not the next one, found no
// hidden layer on it) A ROW THE POINTER RESTS ON IS WHERE THE NEXT CLICK LANDS, as a typed ticker is where the next Enter
// lands. After `delay` ms on one row it is named (`publish(center, sym)`) as the next symbol of the charts showing the
// list's selection; a pointer crossing rows names none (the timer restarts per row), and the selected row is never named.
// ⛔ A NAMED ROW TAKES A HIDDEN LAYER (on a two-layer widget, the only one: the row ahead's), so it is given back:
//   - `leave()`: `forget` ms after the pointer left the rows without entering another, the name is withdrawn
//     (`publish(center, null)`) and the list's own rows return
//   - `quiet(ms)`: an arrow key walks the list; rows that scroll under a resting pointer are not where the member is
//     going. Nothing is named for `ms`, a pending dwell is dropped and a name already given is withdrawn.

/**
 * @param {{publish: (center: string, sym: string|null) => void, center: () => string|null, delay: number, forget?: number, now?: () => number}} o
 * @returns {{over: (sym: string) => void, leave: () => void, quiet: (ms: number) => void, cancel: () => void}}
 */
export function createHoverNext({ publish, center, delay, forget = 400, now = () => Date.now() }) {
  let timer = 0
  let gone = 0
  let at = null
  let named = null      // { center, sym }: what was published and not yet withdrawn
  let quietUntil = 0
  const stop = () => { if (timer) clearTimeout(timer); timer = 0; at = null }
  const stay = () => { if (gone) clearTimeout(gone); gone = 0 }
  const withdraw = () => { const n = named; named = null; if (n) publish(n.center, null) }
  return {
    over(sym) {
      stop(); stay()
      if (!sym || now() < quietUntil) return
      at = sym
      timer = setTimeout(() => {
        timer = 0
        const c = center()
        if (!c || !at || String(at).toUpperCase() === String(c).toUpperCase()) return
        named = { center: c, sym: at }
        publish(c, at)
      }, delay)
    },
    leave() {
      stop(); stay()
      if (named) gone = setTimeout(() => { gone = 0; withdraw() }, forget)
    },
    quiet(ms) { quietUntil = now() + ms; stop(); stay(); withdraw() },
    cancel() { stop(); stay(); named = null },
  }
}
