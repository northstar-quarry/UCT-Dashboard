// What the open lists on a board tell the widgets beside them.
//
// Each Results widget says what it has open and which stock is selected. "Why it's here" and Screens
// read the list that LEADS their colour: the one the member last used there, or the first in reading
// order until they have used one. Only the leading list may put a stock on the colour by itself (when
// a new screen arrives); any list may when the member picks a stock in it.
//
// A chart of a list can also show PART of it: pressing "Technology" in a Breakdown leaves only those stocks in the
// list. That is a way of looking and never an edit: the list's screen stays as it is, saved or not. Each part belongs
// to the widget it was pressed in, and a list shows what all of them have in common.
import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'

export const WHOLE = Object.freeze([])

/** A part as a list keeps it with its options, or null for anything that cannot be one. */
export function readPart(saved) {
  let p = null
  try { p = JSON.parse(saved || 'null') } catch { return null }
  const ok = p && typeof p.text === 'string' && Array.isArray(p.filters) && p.filters.length > 0 && p.filters.every(f => f && typeof f.key === 'string' && typeof f.op === 'string')
  return ok ? { text: p.text, filters: p.filters } : null
}

export function createScreenBus() {
  const lists = new Map() // widget id -> what it said: { color, ...anything the readers use }
  const names = new Map() // widget id -> the screen it last had open, also while it is not drawn (a phone draws one list)
  const parts = new Map() // widget id -> [{ by, text, filters, mark }]: the part of it on show, a new array for every change
  const markets = new Map() // colour -> the options lists of the whole market on it, in the order they came
  const picks = new Map() // colour -> the option contract last pressed on it, as its list had it (options/)
  const used = {} // colour -> the id the member last used on it
  const subs = new Set()
  let order = []
  let charts = new Set()
  let lastUsed = null
  let colors = {} // every list on the board, drawn yet or not: its id -> its colour
  const tell = () => subs.forEach(fn => fn())
  const on = color => [...order.filter(id => lists.has(id)), ...[...lists.keys()].filter(id => !order.includes(id))].filter(id => !color || lists.get(id).color === color)
  const same = (a, b) => { const k = Object.keys(b); return !!a && Object.keys(a).length === k.length && k.every(x => Object.is(a[x], b[x])) }
  // One behind another tab still leads its colour when no list there is in front; it is not one to open a screen in.
  const front = ids => ids.filter(id => !lists.get(id).hidden)
  const lead = color => { const all = on(color), shown = front(all), from = shown.length ? shown : all; return from.includes(used[color]) ? used[color] : from[0] ?? null }
  return {
    subscribe: fn => { subs.add(fn); return () => subs.delete(fn) },
    get: id => (id == null ? null : lists.get(id) || null),
    named: id => names.get(id) || null,
    lead,
    // The list a door that names none means (a link, UCT Agent): the last one used, else the first.
    main: () => { const shown = front(on(null)); return shown.includes(lastUsed) ? lastUsed : shown[0] ?? null },
    // A list on this colour whose tab has not been opened since the page was: it has said nothing yet.
    unopened: color => Object.keys(colors).find(id => colors[id] === color && !lists.has(id)) ?? null,
    charted: color => charts.has(color), // a chart stands on this colour: a stock pressed in any list there goes on it
    // This list's stock is on a chart, so its next stocks are worth fetching ahead.
    drives: id => { const c = lists.get(id)?.color; return !!c && charts.has(c) && lead(c) === id },
    say(id, value) { if (!same(lists.get(id), value)) { lists.set(id, value); names.set(id, value.screenName); tell() } },
    drop(id) { if (lists.delete(id)) tell() },
    // Its tab went behind another (or the widget left: `arrange` says so next). What it last said stands.
    hide(id) { const v = lists.get(id); if (v && !v.hidden) { lists.set(id, { ...v, hidden: true }); tell() } },
    use(id) { const c = lists.get(id)?.color; if (c && (used[c] !== id || lastUsed !== id)) { used[c] = id; lastUsed = id; tell() } },
    // The one that may put a stock on the colour by itself: the Results list that leads it, else the first options list there.
    leader: color => lead(color) ?? markets.get(color)?.[0] ?? null,
    join(color, id) {
      markets.set(color, [...(markets.get(color) || []), id])
      return () => { const left = markets.get(color).filter(x => x !== id); if (left.length) markets.set(color, left); else markets.delete(color) }
    },
    picked: color => picks.get(color) || null,
    pick(color, contract) { if ((picks.get(color)?.contract || null) !== (contract?.contract || null)) { if (contract) picks.set(color, contract); else picks.delete(color); tell() } },
    parts: id => parts.get(id) || WHOLE,
    // `by`: the widget it was pressed in; its last part goes. Without a part that is all; without `by` the whole list is back.
    show(id, by = null, part = null) {
      const had = parts.get(id) || WHOLE
      const next = by == null ? WHOLE : [...had.filter(p => p.by !== by), ...(part ? [{ ...part, by }] : [])]
      if (!had.length && !next.length) return
      if (next.length) parts.set(id, next)
      else parts.delete(id)
      tell()
    },
    // The board's own facts: its lists in reading order, the colours that have a chart, and every widget on it
    // (a list, or a part whose widget has left, goes with it). `listColors`: { list: its colour }.
    arrange(ids, chartColors, all = null, listColors = {}) {
      order = ids
      colors = listColors
      if (all) for (const id of [...lists.keys()]) if (!all.includes(id)) lists.delete(id)
      charts = new Set(chartColors)
      if (all) for (const [id, had] of [...parts]) { const left = had.filter(p => all.includes(p.by)); if (left.length !== had.length) { if (left.length) parts.set(id, left); else parts.delete(id) } }
      tell()
    },
  }
}

// The same bus to look through but not speak on: a second drawing of a widget (the settings window's
// preview) has that widget's id, and must not answer for it or take it off when it goes.
const nothing = () => {}
export const readOnlyBus = bus => ({ ...bus, say: nothing, drop: nothing, hide: nothing, use: nothing, show: nothing, pick: nothing, join: () => nothing, arrange: nothing })

// { bus, ask, askAbout, wanted, places, visitFor(id), onKept(id), addResults(color, opts) } for the widgets of one board.
// `askAbout` asks the questions of the widgets that draw a list (analysis/askAbout.js); `wanted`: colour -> the fields
// they read off its selected stock. `phone`: on a phone's board only (phone/PhoneWorkspace.jsx), { stock(ticker): show a
// stock that was pressed, show(id): bring that widget in front, widget(id): what can be done with it, Hub, List: the list on the joystick }. `visitFor` answers WAITING while the screen a link asked for is still being read. `copy`: this is the settings
// window's drawing of a widget, which must leave the keyboard to the widget itself.
export const WAITING = Object.freeze({ waiting: true })
export const ScreenerBoardContext = createContext(null)
export const useScreenerBoard = () => useContext(ScreenerBoardContext)

// `pick(bus)` must return a primitive, or an object the bus holds.
export function useBus(bus, pick) {
  return useSyncExternalStore(useCallback(fn => bus.subscribe(fn), [bus]), () => pick(bus))
}
