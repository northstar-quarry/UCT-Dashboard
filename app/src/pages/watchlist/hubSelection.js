// app/src/pages/watchlist/hubSelection.js
//
// ⚡ (2026-12-14, the flip floor) THE LIST'S SELECTION, DERIVED FROM THE HUB'S CHANGES AND THE MEMBER'S OWN PICKS, WITH
// NO STATE WRITTEN WHILE RENDERING.
//
// The rule (unchanged since 2026-11-30): a NEW hub symbol (a chart's search, another list, this list's own press) is the
// selection, whatever was picked here before; a row picked here is never undone by an OLD hub symbol; a hub that goes
// empty keeps the selection it had.
// It was kept as two states adjusted during render (`seenHubSym`, then `selectedSym`). An update made while rendering
// makes React run the component's body AGAIN before it commits (renderWithHooksAgain), and the hub changes on every
// arrow press, inside the key's task: the whole Watchlists body ran twice in every press (the slow-PC CPU profiles,
// run v2p-20261214T0333Z: 4.9 ms of re-run bodies in the arrow flip's key task at ~4x CPU, the list's among them).
// Here the hub's changes are COUNTED as the renders see them (a ref: only ever the store's own values, in order, so a
// render React throws away leaves a true count), each pick is stamped with the count it was made at, and the selection
// is whichever is newer. Nothing is written while rendering except that count.

/** What the list's renders have seen of the hub: the hub now, how many changes, the last non-empty one and when. */
export function createHubSeen(hub) {
  return { hub, seq: 0, last: hub || null, lastSeq: hub ? 0 : -1 }
}

/** A render's look at the hub (idempotent for the same hub: StrictMode's second render counts nothing). */
export function observeHub(seen, hub) {
  if (hub === seen.hub) return
  seen.hub = hub
  seen.seq += 1
  if (hub) { seen.last = hub; seen.lastSeq = seen.seq }
}

/** No pick yet: the mount shows no selection until its effect selects the hub (the selection scroll finds its row). */
export const NO_PICK = Object.freeze({ sym: null, seq: 0 })

/** A pick made now: stamped with the hub changes seen so far. */
export function pickAt(seen, sym) {
  return { sym, seq: seen.seq }
}

/** The selection: a non-empty hub symbol that changed after the last pick, else the pick. */
export function selectionOf(seen, pick) {
  return seen.lastSeq > pick.seq ? seen.last : pick.sym
}
