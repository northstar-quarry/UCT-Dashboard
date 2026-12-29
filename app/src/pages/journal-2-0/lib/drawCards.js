// A card of a note draws itself when it comes near the screen (components/notebook/WidgetEmbedView.jsx). A picture or a print of
// the whole note (exportNote.js) needs every one of them: `drawCards` asks for them all and waits until they are drawn, but not
// for ever: a card whose data does not come is taken as it is.
export const DRAW_CARDS = 'uct:draw-cards'

const later = (ms) => new Promise((done) => setTimeout(done, ms))

// What a card shows while its code or its numbers are on the way (the Charts widgets each have a sign of their own).
const WAITING = '[data-card-waiting], [data-widget-embed-view] :is([aria-busy="true"], [aria-label^="Loading"], [class*="spinner" i])'

export async function drawCards(root, longest = 8000) {
  const busy = () => root.querySelector(WAITING)
  window.dispatchEvent(new CustomEvent(DRAW_CARDS))
  if (!busy()) return
  const end = Date.now() + longest
  while (busy() && Date.now() < end) await later(150)
  await later(400) // a chart paints its bars a moment after they arrived
}
