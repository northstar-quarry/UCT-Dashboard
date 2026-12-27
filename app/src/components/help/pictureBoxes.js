// The marks a member draws on their picture before it is sent (Release 3 spec D). Pure.
//
//   box   = { id, tool: 'highlight' | 'hide', x, y, w, h }
//           fractions of the picture, 0 to 1, four decimals; w and h at least 0.01; always inside the picture
//   state = { boxes: [box], past: [[box]], seq, last }
//           past: the last 50 lists of boxes, oldest first (what Undo goes back to)
//           seq:  the last id given out (never reused, so a box that came back by Undo keeps its key)
//           last: the box last moved or resized and when: more of the same within 800 ms is ONE Undo step
// Fractions, never pixels: the same boxes place the overlays on the thumbnail and in the preview (percent) and are
// multiplied by the picture's natural size when it is flattened (shot/shotEncode.js). A resized window needs no maths.
// Every function returns a new state (or the same one when nothing changed) and never changes the one it was given.

export const MIN_SIDE = 0.01
export const PAST_MAX = 50
export const MERGE_MS = 800
export const TOOLS = Object.freeze(['highlight', 'hide'])

const four = (n) => Math.round(n * 10000) / 10000
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback)
const between = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

/** A box made valid: a known tool, sides of at least 1 percent, wholly inside the picture, four decimals. */
export function clampBox(box) {
  const w = between(num(box?.w, MIN_SIDE), MIN_SIDE, 1)
  const h = between(num(box?.h, MIN_SIDE), MIN_SIDE, 1)
  const x = between(num(box?.x), 0, 1 - w)
  const y = between(num(box?.y), 0, 1 - h)
  return { id: box?.id, tool: box?.tool === 'hide' ? 'hide' : 'highlight', x: four(x), y: four(y), w: four(w), h: four(h) }
}

/** No boxes, nothing to undo. */
export const emptyBoxes = () => ({ boxes: [], past: [], seq: 0, last: null })

const same = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
const remember = (state) => [...state.past, state.boxes].slice(-PAST_MAX)

/** A new box of `tool` at `rect` ({ x, y, w, h } in fractions). It is the last in the list. */
export function addBox(state, tool, rect) {
  const seq = (state.seq || 0) + 1
  const box = clampBox({ ...rect, id: seq, tool })
  return { boxes: [...state.boxes, box], past: remember(state), seq, last: null }
}

function change(state, id, next, now) {
  const at = state.boxes.findIndex((b) => b.id === id)
  if (at < 0) return state
  const before = state.boxes[at]
  const after = next(before)
  if (same(before, after)) return state
  const boxes = state.boxes.map((b, i) => (i === at ? after : b))
  // more of the same box within 800 ms: the step Undo goes back to is the one before the first of them
  const merged = !!state.last && state.last.id === id && now - state.last.at <= MERGE_MS
  return { boxes, past: merged ? state.past : remember(state), seq: state.seq, last: { id, at: now } }
}

/** Moves a box by (dx, dy) fractions; it stops at the picture's edge. */
export function moveBox(state, id, dx, dy, now = Date.now()) {
  return change(state, id, (b) => clampBox({ ...b, x: b.x + num(dx), y: b.y + num(dy) }), now)
}

/** Grows or shrinks a box by (dw, dh) fractions from its top left corner; it stops at the picture's edge and at 1 percent. */
export function resizeBox(state, id, dw, dh, now = Date.now()) {
  return change(state, id, (b) => clampBox({
    ...b,
    w: between(b.w + num(dw), MIN_SIDE, Math.max(MIN_SIDE, 1 - b.x)),
    h: between(b.h + num(dh), MIN_SIDE, Math.max(MIN_SIDE, 1 - b.y)),
  }), now)
}

/** Takes a box away. */
export function removeBox(state, id) {
  if (!state.boxes.some((b) => b.id === id)) return state
  return { boxes: state.boxes.filter((b) => b.id !== id), past: remember(state), seq: state.seq, last: null }
}

/** One step back. With nothing to undo, the same state. */
export function undo(state) {
  if (!state.past.length) return state
  return { boxes: state.past[state.past.length - 1], past: state.past.slice(0, -1), seq: state.seq, last: null }
}

export const canUndo = (state) => state.past.length > 0
