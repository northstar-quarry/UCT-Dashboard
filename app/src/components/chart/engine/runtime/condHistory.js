// app/src/components/chart/engine/runtime/condHistory.js
//
// ─── THE HISTORY OF CODE THAT DOES NOT RUN ON EVERY BAR ───
//
// Captured 2026-12-12 (`vw-block-local-deep`, NYSE:RDDT 685 bars and AMEX:SPY 8,526, both from the listing): inside an
// `if` that skips bars, `x[k]` is what the name held k BARS back, and a bar the block skipped carries the last run's
// value forward. It is not "k runs back" (wrong on 173 of 325 RDDT runs at k = 2). The same reading fits what
// `ta.change(x, n)`, `ta.mom` and `ta.roc` subtract (`vw-w4-arm-runs` C01 / C02, `vw-cond-builtins`).
//
// Two-input kernels in `CARRIED2`'s shape `(st, off, first, second, n)`, so the VM drives them with the opcode it has.
// They live here, not in `interpret.js`: they have no columnar or Python twin, because a column runs on every bar.

/** ring of the last n + 1 writes: [cursor, count, bar_0, value_0, …] */
const CARRY_CELLS = (n) => 2 + 2 * (n + 1)
function carryInit(st, off, n) { st.fill(NaN, off, off + CARRY_CELLS(n)); st[off] = 0; st[off + 1] = 0 }
/** `first` is this bar's index, `second` the value written on it. Answers the value of the newest write that is at
 *  least n bars old; `na` while there is none. Among the last n + 1 writes the oldest is always n bars old or older
 *  (each is on its own bar), so the ring never loses the answer. */
function carryStep(st, off, bar, value, n) {
  const size = n + 1
  const cur = st[off]
  st[off + 2 + 2 * cur] = bar
  st[off + 3 + 2 * cur] = value
  const count = Math.min(size, st[off + 1] + 1)
  st[off] = (cur + 1) % size
  st[off + 1] = count
  for (let j = 0; j < count; j += 1) {
    const at = off + 2 + 2 * ((cur - j + size) % size)
    if (st[at] <= bar - n) return st[at + 1]
  }
  return NaN
}

export const COND_KERNELS = Object.freeze({
  carryBack: Object.freeze({ cells: CARRY_CELLS, init: carryInit, step: carryStep }),
})
