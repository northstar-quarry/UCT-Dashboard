/** Runs `work` while nothing about `el` moves softly. With "reduce motion" every change of style is a very short transition (tokens.css),
 *  and a place or size read in the same breath is the one before: a popup drawn a second time was moved off the screen (seen 2026-12-31). */
export default function still(el, work) {
  const softly = el.style.transition
  el.style.transition = 'none'
  work()
  el.getBoundingClientRect()                    // it stands there now, before it may move softly again
  el.style.transition = softly
}
