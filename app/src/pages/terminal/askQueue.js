// A question typed on the command line, on its way to the ASK panel that will answer it.
//
// ⛔ A QUESTION IS NEVER PART OF THE BOARD. The panel's command stays `ASK`: a question kept in the saved board, the address bar or
// the history would be asked again, and paid for again, on every reload. So it is handed over once, in memory, and taken once.
let waiting = null
let since = 0
// A panel that never came up (a failed load) must not ask, and spend, much later when ASK is next opened.
const KEEP_MS = 60_000
const listeners = new Set()

/** Hand `question` to the ASK panel: the one on screen takes it now, one still loading takes it when it is ready. */
export function sendQuestion(question) {
  const q = String(question || '').trim()
  if (!q) return
  waiting = q
  since = Date.now()
  for (const take of [...listeners]) { if (waiting != null) take() }
}

/** The question waiting, or null. Taking it empties the slot, so two panels never both ask it. */
export function takeQuestion() {
  const q = Date.now() - since <= KEEP_MS ? waiting : null
  waiting = null
  return q
}

/** Called when a question is waiting. Returns the way to stop listening. */
export function onQuestion(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
