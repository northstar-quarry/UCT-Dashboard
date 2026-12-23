// The door to motion.js (its own chunk, so the entry and the Notebook's first open carry none of it). `motion()` is
// the loaded module or null; a caller with null simply does not animate, and nothing ever waits for the load.
let mod = null
export const motion = () => mod
export function loadMotion() {
  if (!mod) import('./motion').then((m) => { mod = m }, () => {})
}
/** Test seam. */
export function __setMotion(m) { mod = m }
