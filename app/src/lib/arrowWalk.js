// app/src/lib/arrowWalk.js
//
// ⭐ (2026-12-19, lever B's concurrent pairs: parking the device worker's background answers behind the urgent reads moved
// arrow presses (p50 88 -> 66 ms, flip 58% -> 68%) and cost the click tail) IS AN ARROW WALK ON NOW? The member pressed
// ArrowUp / ArrowDown within ARROW_WALK_QUIET_MS, and the walk (arrows each within that of the last) began at most
// ARROW_WALK_MAX_MS ago. Any other key, a pointer press or the wheel ends it at once: a click or a typed switch (its Enter) is never
// inside a walk. Read through the page's one press clock (lib/pressClock: no listener of this module's own).
import { onPress, PRESS } from './pressClock'

/** How long after the last arrow key the walk stays on. */
export const ARROW_WALK_QUIET_MS = 300
/** The longest a walk stays on from its first arrow (a held key or a long walk: off after this until a pause). */
export const ARROW_WALK_MAX_MS = 2000
const ARROWS = new Set(['ArrowDown', 'ArrowUp'])

let _startAt = -Infinity   // the walk's first arrow
let _lastAt = -Infinity    // its newest arrow
let _bound = null

function _ensure() {
  if (_bound) return
  _bound = onPress((e) => {
    const now = Date.now()
    if (e && typeof e.key === 'string' && ARROWS.has(e.key)) {
      if (!(now - _lastAt < ARROW_WALK_QUIET_MS)) _startAt = now   // (a pause ended the last walk: a new one)
      _lastAt = now
      return
    }
    _startAt = -Infinity; _lastAt = -Infinity   // any other key, a pointer press, the wheel: no walk
  }, PRESS)
}

/** Is an arrow walk on now? Starts the clock on first use. */
export function arrowWalkActive(now = Date.now()) {
  _ensure()
  return now - _lastAt < ARROW_WALK_QUIET_MS && now - _startAt < ARROW_WALK_MAX_MS
}

/** Start listening now (a walk before the first read must count). */
export function ensureArrowWalk() { _ensure() }

/** Tests: forget the walk. */
export function __resetArrowWalkForTests() { _startAt = -Infinity; _lastAt = -Infinity }
