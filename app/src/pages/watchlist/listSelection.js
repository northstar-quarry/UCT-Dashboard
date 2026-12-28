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
import { createContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createHubSeen, observeHub, NO_PICK, pickAt, selectionOf } from './hubSelection'

/** A list's selection: the hub's changes as its renders see them, the member's last pick, and who listens. */
export function createListSelection(hub) {
  const seen = createHubSeen(hub)
  let pick = NO_PICK
  const subs = new Set()
  // (S2) the rows: each row's listener under its symbol, and the rows committed as the selection (`lit`). A change tells
  // the lit rows and the new selection's rows, never the rest of the list: each of those decides whether it flips.
  const rows = new Map()
  const lit = new Set()
  const get = () => selectionOf(seen, pick)
  let version = 0
  const tellRows = () => {
    const told = new Set(lit)
    for (const f of rows.get(get()) || []) told.add(f)
    for (const f of told) f()
  }
  const notify = () => {
    version += 1
    for (const f of [...subs]) f()
    tellRows()
  }
  return {
    /** The selection now (hubSelection.selectionOf). */
    get,
    /** How many times the listeners were told (a subscriber that arrives late sees what it missed). */
    version: () => version,
    /** `cb()` after every pick (and every hub change told through `hub`); returns the unsubscribe. */
    subscribe(cb) { subs.add(cb); return () => { subs.delete(cb) } },
    /** (S2) One row's listener: told when the selection moves while the row is `isLit` (committed as the selection), or
     *  moves onto `sym`. Returns the unsubscribe. */
    watchRow(sym, isLit, cb) {
      let set = rows.get(sym)
      if (!set) { set = new Set(); rows.set(sym, set) }
      set.add(cb)
      if (isLit) lit.add(cb)
      return () => {
        set.delete(cb)
        if (!set.size && rows.get(sym) === set) rows.delete(sym)
        lit.delete(cb)
      }
    },
    /** A render's look at the hub (hubSelection.observeHub): counted, nobody told (nothing is set while rendering). */
    observe(h) { observeHub(seen, h) },
    /** (S2) After the commit of a render that looked at the hub: the rows whose committed answer is no longer the
     *  selection render again (a row lit by a pick the render did not see; `useRowSelected`). Usually none. */
    settle() { tellRows() },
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

/** The selection, read in render; the component renders again after each pick, in the lane the pick was made in.
 *  (S3) `follow` false: read in render only, never rendered again for a pick (a list whose host hands it a store). */
export function useListSelection(store, follow = true) {
  const [, bump] = useState(0)
  const at = store.version()   // (what this render saw)
  useLayoutEffect(() => {
    if (!follow) return undefined
    const off = store.subscribe(() => bump((n) => n + 1))
    // (a pick made between this render and the subscription: render again)
    if (store.version() !== at) bump((n) => n + 1)
    return off
  }, [store, follow])   // eslint-disable-line react-hooks/exhaustive-deps -- `at` is read once, at subscription
  return store.get()
}

/** (S2) The list's selection store, for its rows. Its value is the store itself: stable for the list's life, so the
 *  context never re-renders a row; a row re-renders through its own subscription (`useRowSelected`). */
export const ListSelectionContext = createContext(null)

/**
 * (S2) Is this row the selection? Read from the store in the row's render, so it is never a stale answer. The row renders
 * again when the selection moves onto it or off it (its own subscription, in the lane of the pick that moved it: an
 * arrow's transition stays one), and only then: the other rows of the list are never told.
 * `rendered`: what the list's own render saw for this row (`selected === sym` there). A hub change the list sees while
 * rendering (`observe`) tells nobody, so the list hands it down as this prop, and the row renders in that same pass.
 * Without a store (a row rendered outside a list) it is the answer.
 */
export function useRowSelected(store, sym, rendered = false) {
  const [, bump] = useState(0)
  const on = store ? sym != null && store.get() === sym : !!rendered
  const onRef = useRef(on)
  useLayoutEffect(() => {
    onRef.current = on
    if (!store) return undefined
    const tell = () => { if ((store.get() === sym) !== onRef.current) bump((n) => n + 1) }
    const off = store.watchRow(sym, on, tell)
    // (the selection moved between this render and its commit: render again)
    tell()
    return off
  }, [store, sym, on])
  return on
}

/**
 * (S2) A store's value (`get` / `subscribe`: the list's selection, a hub), read in render. The component renders again
 * when the value moves, in the lane of the change that moved it (plain React state set from the store's notify, never
 * `useSyncExternalStore`: a pick inside a transition stays a transition), and only then. A commit that shows a value the
 * store has moved off since (it moved while that render was under way) renders again at once.
 */
export function useStoreValue(store) {
  const [, bump] = useState(0)
  const value = store ? store.get() : null
  const shown = useRef(value)
  useLayoutEffect(() => {
    shown.current = value
    if (store && store.get() !== value) bump((n) => n + 1)
  })
  useLayoutEffect(() => {
    if (!store) return undefined
    const tell = () => { if (store.get() !== shown.current) bump((n) => n + 1) }
    const off = store.subscribe(tell)
    tell()   // (a change between this render and the subscription)
    return off
  }, [store])
  return value
}

/**
 * (S2) `run(value)` after the commit that shows a new value of `store` (or a change of one of `deps`), from a child that
 * renders nothing: an effect of the selection (or of the hub), without the render of the component that owns it. `run`
 * may return a cleanup, as an effect does; it is the latest one the owner rendered (its other inputs are the owner's last
 * render's). Rendered by the owner, it also renders with it, so a value the owner's render moved (a hub change it saw) is
 * run in that same commit.
 */
export function SelectionEffect({ store, run, deps = [] }) {
  const value = useStoreValue(store)
  useEffect(() => run(value), [value, ...deps])   // eslint-disable-line react-hooks/exhaustive-deps -- `run` is the owner's latest
  return null
}

/**
 * ⚡ (2026-12-28, press design B item 4, `uct.press.quietResets`) `run()` after each change of `hub`'s symbol, with no React state:
 * for work that draws nothing. The /charts board's list hands its symbol to this store in the LAYOUT phase of the press's own
 * commit, so a SelectionEffect following it was one more commit inside every press, of one component that renders null.
 * ⛔ IN A MICROTASK, never inside the store's telling: the layout phase it is told in comes before the charts' own effects of
 * the same commit, and what `run` clears (the row name a rest or a press gave the charts) must be cleared after they have
 * followed the new symbol, exactly where the extra commit's passive effect ran.
 */
export function HubFollower({ hub, run }) {
  const runRef = useRef(run)
  useLayoutEffect(() => { runRef.current = run })
  useEffect(() => {
    let alive = true
    let at = hub.get()
    const off = hub.subscribe(() => {
      const now = hub.get()
      if (now === at) return
      at = now
      queueMicrotask(() => { if (alive) runRef.current() })
    })
    return () => { alive = false; off() }
  }, [hub])
  return null
}

/** (S3) The selection, for a child that renders it: `children(selection)`, rendered again only when it moves. */
export function SelectionView({ store, children }) {
  return children(useStoreValue(store))
}

/**
 * (S3) A host's PLAIN symbol (ChartsSymContext `sym`, no `symStore`), as the store the list's readers take: `saw(sym)` in
 * the list's render; nobody is ever told, because a host with a plain symbol renders the list for each change, and the
 * readers that render with it read it in that pass.
 */
export function createPlainHub() {
  let sym = null
  return {
    get: () => sym,
    subscribe: () => () => {},
    saw(s) { sym = s },
  }
}
