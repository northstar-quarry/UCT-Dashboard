// What the open lists on a board tell the widgets beside them.
//
// Each Results widget says what it has open and which stock is selected. "Why it's here" and Screens
// read the list that LEADS their colour: the one the member last used there, or the first in reading
// order until they have used one. Only the leading list may put a stock on the colour by itself (when
// a new screen arrives); any list may when the member picks a stock in it.
import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'

export function createScreenBus() {
  const lists = new Map() // widget id -> what it said: { color, ...anything the readers use }
  const used = {} // colour -> the id the member last used on it
  const subs = new Set()
  let order = []
  let charts = new Set()
  let lastUsed = null
  const tell = () => subs.forEach(fn => fn())
  const on = color => [...order.filter(id => lists.has(id)), ...[...lists.keys()].filter(id => !order.includes(id))].filter(id => !color || lists.get(id).color === color)
  const same = (a, b) => { const k = Object.keys(b); return !!a && Object.keys(a).length === k.length && k.every(x => Object.is(a[x], b[x])) }
  const lead = color => (lists.get(used[color])?.color === color ? used[color] : on(color)[0] ?? null)
  return {
    subscribe: fn => { subs.add(fn); return () => subs.delete(fn) },
    get: id => (id == null ? null : lists.get(id) || null),
    lead,
    // The list a door that names none means (a link, UCT Agent): the last one used, else the first.
    main: () => (lists.has(lastUsed) ? lastUsed : on(null)[0] ?? null),
    // This list's stock is on a chart, so its next stocks are worth fetching ahead.
    drives: id => { const c = lists.get(id)?.color; return !!c && charts.has(c) && lead(c) === id },
    say(id, value) { if (!same(lists.get(id), value)) { lists.set(id, value); tell() } },
    drop(id) { if (lists.delete(id)) tell() },
    use(id) { const c = lists.get(id)?.color; if (c && (used[c] !== id || lastUsed !== id)) { used[c] = id; lastUsed = id; tell() } },
    // The board's own facts: its lists in reading order, and the colours that have a chart.
    arrange(ids, chartColors) { order = ids; charts = new Set(chartColors); tell() },
  }
}

// The same bus to look through but not speak on: a second drawing of a widget (the settings window's
// preview) has that widget's id, and must not answer for it or take it off when it goes.
const nothing = () => {}
export const readOnlyBus = bus => ({ ...bus, say: nothing, drop: nothing, use: nothing, arrange: nothing })

// { bus, ask, places, visitFor(id), onKept(id), addResults(color, opts) } for the widgets of one board. `visitFor`
// answers WAITING while the screen a link asked for is still being read. `copy`: this is the settings
// window's drawing of a widget, which must leave the keyboard to the widget itself.
export const WAITING = Object.freeze({ waiting: true })
export const ScreenerBoardContext = createContext(null)
export const useScreenerBoard = () => useContext(ScreenerBoardContext)

// `pick(bus)` must return a primitive, or an object the bus holds.
export function useBus(bus, pick) {
  return useSyncExternalStore(useCallback(fn => bus.subscribe(fn), [bus]), () => pick(bus))
}
