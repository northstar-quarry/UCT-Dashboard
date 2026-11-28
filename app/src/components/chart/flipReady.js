// app/src/components/chart/flipReady.js
//
// ⭐⭐ (2026-11-28, COV-def-wm-arrows: presses 0-2 and 7-8 never moved the W+M board) CAN THIS CHART'S DOUBLE BUFFER FLIP
// TO `sym` NOW? The double buffer decides on the symbol the handoff RELEASES (useDoubleBuffer's `sym` is
// useSymbolHandoff's), so a press to the row its shadow already shows whole still waited behind the daily hold: a W/M hold
// that outlived the 3.2 s between presses was left for the next press, and the board never moved, though the shadow held
// the row. The handoff asks here first (sameTaskRoute): a row the shadow can flip to is shown at once, and the flip shows
// it. One probe per member (the token the widget's chart paints under), set by its useDoubleBuffer. A leaf.

const _probes = new WeakMap()

/** `member`'s double buffer answers flipReadyFor through `fn(sym) -> boolean`; null takes it away. */
export function setFlipProbe(member, fn) {
  if (!member || typeof member !== 'object') return
  if (typeof fn === 'function') _probes.set(member, fn)
  else _probes.delete(member)
}

/** Would `member`'s double buffer FLIP to `sym` if the handoff released it now (its own decision, asked early)? */
export function flipReadyFor(member, sym) {
  if (!member || typeof member !== 'object' || !sym) return false
  const fn = _probes.get(member)
  if (!fn) return false
  try { return fn(sym) === true } catch { return false }
}

// ⭐ (2026-11-28, the 'stale' refusal) BRING THE SHADOW CURRENT IN THE PRESS'S OWN TASK. A shadow whose chart reported a
// pass of the row, and whose bars the store has since moved on from (a tick, a history page), was refused ('stale') and
// the press took the normal switch (MEM50 NXJ 137 ms). The press asks the member first (handoffGroups.beginGroupSwitch):
// its double buffer runs the shadow's waiting re-render synchronously, so the shadow reports the store's CURRENT bars
// and the decision that follows is the unchanged flipDecision (the very array the normal switch would draw, or no flip).
const _fresheners = new WeakMap()
/** `member`'s double buffer brings its shadow current for a press to `sym` through `fn(sym)`; null takes it away. */
export function setFlipFreshener(member, fn) {
  if (!member || typeof member !== 'object') return
  if (typeof fn === 'function') _fresheners.set(member, fn)
  else _fresheners.delete(member)
}
/** Before a press to `sym` is decided: bring `member`'s shadow current if it is the row's and only stale. */
export function freshenForFlip(member, sym) {
  if (!member || typeof member !== 'object' || !sym) return false
  const fn = _fresheners.get(member)
  if (!fn) return false
  try { return fn(sym) === true } catch { return false }
}
