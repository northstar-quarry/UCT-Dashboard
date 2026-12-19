// app/src/lib/arrowWalk.js
//
// ⭐ (2026-12-19, lever B's concurrent pairs: parking the device worker's background answers behind the urgent reads moved
// arrow presses (p50 88 -> 66 ms, flip 58% -> 68%) and cost the click tail) IS AN ARROW WALK ON NOW? The member's last
// discrete input was ArrowUp / ArrowDown, at most ARROW_WALK_IDLE_MS ago, and no pointer press or Enter came within
// ARROW_WALK_HOLD_MS. Any other key, a pointer press or the wheel ends it at once; a pointer press or Enter also keeps it off for
// ARROW_WALK_HOLD_MS (a click or a typed switch needs the warm answers it is owed, even if an arrow follows at once).
// (#5424 pair 1: the first gate, on only within 300 ms of the last arrow, let ONE answer park per run against ~180 in #5398:
// an arrow switch's answers come later than that.) Read through the page's one press clock (lib/pressClock: no listener of
// this module's own).
import { onPress, PRESS } from './pressClock'

/** How long after the last arrow key the walk stays on (an idle page is no walk). */
export const ARROW_WALK_IDLE_MS = 5000
/** How long a pointer press or Enter keeps it off, even after an arrow. */
export const ARROW_WALK_HOLD_MS = 1000
const ARROWS = new Set(['ArrowDown', 'ArrowUp'])

let _lastAt = -Infinity    // the newest arrow, while the last input is an arrow
let _holdAt = -Infinity    // the newest pointer press or Enter
let _bound = null

function _ensure() {
  if (_bound) return
  _bound = onPress((e) => {
    const now = Date.now()
    if (e && typeof e.key === 'string' && ARROWS.has(e.key)) { _lastAt = now; return }
    _lastAt = -Infinity   // any other key, a pointer press, the wheel: no walk
    if (e && (e.type === 'pointerdown' || e.key === 'Enter')) _holdAt = now
  }, PRESS)
}

/** Is an arrow walk on now? Starts the clock on first use. */
export function arrowWalkActive(now = Date.now()) {
  _ensure()
  return now - _lastAt < ARROW_WALK_IDLE_MS && !(now - _holdAt < ARROW_WALK_HOLD_MS)
}

/** Start listening now (a walk before the first read must count). */
export function ensureArrowWalk() { _ensure() }

/** Tests: forget the walk. */
export function __resetArrowWalkForTests() { _lastAt = -Infinity; _holdAt = -Infinity }
