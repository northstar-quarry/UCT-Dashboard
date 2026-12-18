// app/src/pages/watchlist/listSelection.js
//
// ⭐ (2026-12-18, lever 2 step S1: the list selection read by a per-row subscription, not by the whole page) ONE LIST'S
// SELECTION, AS A STORE. Watchlists derived `selectedSym` in its render from the hub's changes and the member's own picks
// (hubSelection.js: that rule is unchanged and stays the ONE rule; this module only holds its inputs). Held here, the
// pieces of the page that need the selection can subscribe to it (later steps: each row, the selection's effects), so a
// switch stops re-running the whole page body.
//
// ⛔ A PICK INSIDE A TRANSITION STAYS A TRANSITION. An arrow press picks inside startTransition on purpose (Watchlists'
// keydown: a fast scan interrupts the previous row's render; measured 2026-11-20/30). `useSyncExternalStore` renders a store
// change made inside a transition as BLOCKING, so the subscription here is plain React state, set synchronously from the
// store's notify: called inside the press's startTransition, it takes the transition's lane, as the old `setSelPick` did.
import { useLayoutEffect, useState } from 'react'
import { createHubSeen, observeHub, NO_PICK, pickAt, selectionOf } from './hubSelection'

/** A list's selection: the hub's changes as its renders see them, the member's last pick, and who listens. */
export function createListSelection(hub) {
  const seen = createHubSeen(hub)
  let pick = NO_PICK
  const subs = new Set()
  const get = () => selectionOf(seen, pick)
  let version = 0
  const notify = () => { version += 1; for (const f of [...subs]) f() }
  return {
    /** The selection now (hubSelection.selectionOf). */
    get,
    /** How many times the listeners were told (a subscriber that arrives late sees what it missed). */
    version: () => version,
    /** `cb()` after every pick (and every hub change told through `hub`); returns the unsubscribe. */
    subscribe(cb) { subs.add(cb); return () => { subs.delete(cb) } },
    /** A render's look at the hub (hubSelection.observeHub): counted, nobody told (nothing is set while rendering). */
    observe(h) { observeHub(seen, h) },
    /** The hub changed outside any render: counted, and the listeners told. */
    hub(h) { const was = get(); observeHub(seen, h); if (get() !== was) notify() },
    /** The member's pick, stamped with the hub changes seen so far (the old `setSelectedSym`: a stable function). */
    pick(sym) {
      const next = pickAt(seen, sym)
      if (pick.sym === next.sym && pick.seq === next.seq) return
      pick = next
      notify()
    },
  }
}

/** The selection, read in render; the component renders again after each pick, in the lane the pick was made in. */
export function useListSelection(store) {
  const [, bump] = useState(0)
  const at = store.version()   // (what this render saw)
  useLayoutEffect(() => {
    const off = store.subscribe(() => bump((n) => n + 1))
    // (a pick made between this render and the subscription: render again)
    if (store.version() !== at) bump((n) => n + 1)
    return off
  }, [store])   // eslint-disable-line react-hooks/exhaustive-deps -- `at` is read once, at subscription
  return store.get()
}
