// The chart on a Journal board follows the trade a member clicks, as a chart on the Charts board follows a watchlist.
// `BoardChartContext` holds one small store for the page: a row calls `pick`, the charts and the row that is lit read
// `picked`. Outside a board, or on a board with no chart that follows, there is nothing to pick for and a row does what
// it always did.
import { Suspense, createContext, createElement, useContext, useSyncExternalStore } from 'react'
import { activeStop, hasNoRealStop } from '../../../lib/journal-2-0/calculations'
import lazyChunk from './lazyChunk'

export function createPickStore() {
  let now = null            // { sym, id, day, lines, n }
  let n = 0
  const subs = new Set()
  return {
    get: () => now,
    subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn) } },
    // The same row pressed again takes the chart back from a symbol typed into it, so every pick counts.
    pick: (next) => {
      const sym = String(next?.sym || '').trim().toUpperCase()
      if (!/^[A-Z0-9][A-Z0-9.:^/-]{0,14}$/.test(sym)) return false
      n += 1
      now = { sym, id: next.id ?? null, day: next.day || null, lines: next.lines || null, n }
      for (const fn of [...subs]) fn()
      return true
    },
  }
}

// ⭐ (2026-12-28, the chart-speed sprint) ...and a row that opens a page asks for that page's chart ahead of the click: `{rowsAhead()}`, drawn inside the
// element that holds the rows, listens there (components/chart/rowsAheadEars.jsx). A row says what it opens: data-opens-chart="AMD".
// ⛔ OFF UNTIL IT HAS BEEN MEASURED: localStorage uct.listPress.trades = '1' turns it on. ⛔ THESE LINES ARE IN THE JOURNAL'S FIRST LOAD AND STAY THIS
// SMALL, in a file both lists have already (one of its own cost 0.7 KB): the switch is read here by itself, and components/chart/listPressSwitch.js, which
// also knows the server's chart speed kill, is asked again by all that this turns on. (ears that cannot be loaded are no ears: never the error screen)
const Ears = lazyChunk(() => import('../../../components/chart/rowsAheadDoor').then((m) => m.ears()).catch(() => ({ default: () => null })))
let asksAhead = null   // (read once per page load: the lists ask at every render)
const aheadOn = () => { if (asksAhead == null) { try { asksAhead = localStorage.getItem('uct.listPress.trades') === '1' } catch { asksAhead = false } } return asksAhead }
export const rowsAhead = () => (aheadOn() ? createElement(Suspense, null, createElement(Ears, { name: 'trades' })) : null)

/** `{ store, follows }`: `follows` is whether a chart on the open board takes what is picked. */
export const BoardChartContext = createContext(null)
const NOBODY = { get: () => null, subscribe: () => () => {} }

/** What a row does with a click: a function while a chart follows, null when none does. */
export function useBoardPick() {
  const link = useContext(BoardChartContext)
  return link?.follows ? link.store.pick : null
}
/** The id of the row the chart is showing, for lighting it. */
export function useBoardPickedId() {
  const link = useContext(BoardChartContext)
  const store = link?.follows ? link.store : NOBODY
  return useSyncExternalStore(store.subscribe, () => store.get()?.id ?? null)
}

const price = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
const line = (at, color, title) => (price(at) ? [{ price: at, color, title }] : [])
export const LINE = Object.freeze({ entry: '#c9c6be', stop: '#e8665a', exit: '#3fbf9a' })
/** An open position on its chart: where it was bought and where it is stopped out. */
export function positionLines(p) {
  if (!p) return []
  return [...line(p.entryPrice, LINE.entry, 'Entry'), ...(hasNoRealStop(p) ? [] : line(activeStop(p), LINE.stop, 'Stop'))]
}
/** A closed trade on its chart: in and out. */
export const tradeLines = t => (t ? [...line(t.entryPrice, LINE.entry, 'In'), ...line(t.exitPrice, LINE.exit, 'Out')] : [])
const dayOf = v => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null)
export const pickOfPosition = p => ({ sym: p?.isOption ? p.underlying : p?.symbol, id: String(p?.id ?? ''), day: dayOf(p?.entryDate), lines: p?.isOption ? [] : positionLines(p) })
export const pickOfTrade = t => ({ sym: t?.isOption ? t.underlying || t.symbol : t?.symbol, id: String(t?.id ?? ''), day: dayOf(t?.entryDate), lines: t?.isOption ? [] : tradeLines(t) })
