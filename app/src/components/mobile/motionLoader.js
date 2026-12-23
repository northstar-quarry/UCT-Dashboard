/* The lazy door to motion.js (lane M). ⛔ This file is in the entry chunk and on the Notebook's first open, whose
 * byte budget gates promotion: keep it this small. motion.js itself is a chunk of its own (a dynamic import does not
 * count against first open). */
let mod

/** motion.js once it has loaded, else undefined. The first call fetches it; until then motion is simply skipped. */
export const motion = () => (mod || import('./motion').then((m) => { mod = m }, () => {}), mod)
