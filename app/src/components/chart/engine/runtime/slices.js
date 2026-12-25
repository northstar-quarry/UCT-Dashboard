// app/src/components/chart/engine/runtime/slices.js
//
// ⭐⭐ ENGINE 145 — `array.slice` IS A WINDOW ON THE LIST IT WAS TAKEN FROM.
//
// READ on TradingView (`hist-check-218`, `-219`, `-222` to `-225`, NYSE:RDDT 1D):
//   · a write through the slice changes the list, and a write to the list changes the slice (218 p1 / q1, p2 / q2);
//   · the window keeps its place: an item put in or taken out in front of it moves the items under it (218 q5, q15 to
//     q17; 219 a2), one inside it pushes the last item out (218 q6);
//   · an item put into or taken out of the SLICE goes into the list there, and the window grows or shrinks with it
//     (218 p3, p7, p8, p14; 219 a3 to a6, c3 / c4), and so does the slice a slice was taken from (219 b3 / b4), but no
//     other slice of the same list (219 b9);
//   · a list that gets shorter than the window leaves the slice what is still there (222 a1 = 2, 224), nothing when the
//     window starts past its end (225), and the window is whole again once the list is (223 n1, n2);
//   · `array.copy` of a slice shares nothing (219 c1); a slice handed to a function is the same slice (219 f1, f2).
//
// A slice here is an ordinary array that carries where it looks (`VIEW`). It is refilled when it is READ after a change
// to any list of its family, never when the list is written, so a script that slices one long-lived list on every bar
// keeps no list of slices alive. The VM (`OP.ARRAY`), the drawing store and the checkpoints call `freshArgs` / `fresh`
// before they read an array and `wrote` after a member changed one. ⛔ A new reader of arrays outside those must too.

import { CollectionError } from './collections.js'

/** On a slice: `{ parent, from, len, held, seen }` — where the window starts, how long it is, how many items of the
 *  parent it held when it was last filled, and the family's version then. */
export const VIEW = Symbol('uct.array.view')
/** On the list at the top of a family: `{ version }`, one more for every change. */
export const SHARED = Symbol('uct.array.shared')

/** `any`: has this page ever made a slice? Until then no reader pays more than this one look. */
export const SLICES = { any: false }

const topOf = (arr) => { let a = arr; while (a[VIEW]) a = a[VIEW].parent; return a }
const charge = (budget, n) => { if (budget && n > 16) budget.charge('ARRAY_OPERATIONS', n >> 4) }

const fill = (arr, budget) => {
  const v = arr[VIEW]
  const p = v.parent
  if (p[VIEW]) fill(p, budget)
  const version = topOf(p)[SHARED].version
  if (v.seen === version) return
  const n = Math.max(0, Math.min(v.len, p.length - v.from))
  charge(budget, n)
  arr.length = n
  for (let i = 0; i < n; i += 1) arr[i] = p[v.from + i]
  v.held = n
  v.seen = version
}

/** The array as it stands now: a slice is refilled from its list when the family changed since. */
export const fresh = (arr, budget = null) => {
  if (SLICES.any && Array.isArray(arr) && arr[VIEW]) fill(arr, budget)
  return arr
}

/** `fresh` for every array among a call's arguments. */
export const freshArgs = (args, budget) => {
  for (let i = 0; i < args.length; i += 1) if (Array.isArray(args[i]) && args[i][VIEW]) fill(args[i], budget)
}

/** A member changed `arr` (which was fresh before the call): the change goes on to the list it is a window of. */
export const wrote = (arr, budget) => {
  if (!Array.isArray(arr)) return
  let a = arr
  const chain = []
  while (a[VIEW]) {
    const v = a[VIEW]
    const p = v.parent
    if (v.from > p.length) {
      throw new CollectionError('this slice starts past the end of its list, which got shorter since — what Pine does '
        + 'with a change to such a slice has not been measured, so the run stops here')
    }
    charge(budget, p.length)
    if (v.held === a.length) for (let i = 0; i < a.length; i += 1) p[v.from + i] = a[i]
    else {
      const tail = p.slice(v.from + v.held)
      p.length = v.from
      for (const x of a) p.push(x)
      for (const x of tail) p.push(x)
    }
    v.len = a.length
    v.held = a.length
    chain.push(v)
    a = p
  }
  if (!a[SHARED]) return
  a[SHARED].version += 1
  for (const v of chain) v.seen = a[SHARED].version
}

/** `array.slice(src, from, to)`; the caller checked the bounds and that `src` is fresh. */
export const sliceOf = (src, from, to) => {
  SLICES.any = true
  const top = topOf(src)
  if (!top[SHARED]) top[SHARED] = { version: 0 }
  const out = src.slice(from, to)
  out[VIEW] = { parent: src, from, len: to - from, held: to - from, seen: top[SHARED].version }
  return out
}

/** The marks a copy of the run's state carries (`vmState.js::cloneValues`); `copy` copies a value. */
export const copyMarks = (from, to, copy) => {
  if (from[SHARED]) to[SHARED] = { version: from[SHARED].version }
  if (from[VIEW]) to[VIEW] = { ...from[VIEW], parent: copy(from[VIEW].parent) }
}
