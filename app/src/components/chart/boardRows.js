// app/src/components/chart/boardRows.js
//
// ⭐ (2026-12-30, the chart-speed sprint, lane 5 "Every chart screen") THE LISTS OF A JOURNAL BOARD NAME THEIR ROWS TO ITS CHART. A click on a trade or a
// holding switches the board's chart (pages/journal-2-0/board/JournalChart.jsx), and nobody named the row before, so each click was the normal switch. Now
// each chart hears the pointer on the board (./BoardRowsLane.jsx) and names the row by the path every list has (./useRowPress.js). Here is what the charts
// of one board share: who speaks for a security, and WHAT A CLICK ON A ROW WOULD DRAW, by ticker: the trade's entry and exit, a holding's stop, the day it
// was opened.
//
// ⛔ THE SECOND HALF IS NOT AN EXTRA. The click draws those lines and marks that day's candle. A hidden chart that held the candles alone would show them, and
// the lines a frame later: two pictures for one click. So the hidden chart of a ticker draws what the row under the mouse would hand it, and the click,
// which hands the same, changes nothing on it.
// ⛔ A ROW UNDER THE MOUSE IS NEVER PICKED (the store's `pick`): a pick lights the row and takes the chart.
// ⛔ A ROW THE MOUSE ONLY CROSSES DRAWS NOTHING. In a list sorted by symbol the next rows are often the stock a hidden chart is on, each with other lines:
// told of every one, that chart was drawn once a row crossed, in the pointer's own task. It is told once the mouse has stayed, as a row of another stock is
// named (ROW_HOVER_REST_MS). A click that comes sooner tells it itself.
import { ROW_HOVER_REST_MS } from './useRowPress'

/** How many tickers' marks are kept: a board's layers read theirs, and the rows a mouse crosses pass through. */
export const MARKS_KEPT = 8
const words = (p) => (p ? JSON.stringify([p.day || null, p.lines || null]) : '')

export function createBoardRows() {
  const lanes = new Set()   // one a chart: { asked(): its security, tf(): its timeframe, path: useRowPress's }
  const marks = new Map()   // ticker -> the pick of its last row under the mouse, or clicked
  const drawn = new Map()   // ticker -> what a layer on it drew of that, when it last asked
  const subs = new Set()
  let n = 0
  const cap = (m) => { if (m.size > MARKS_KEPT) m.delete(m.keys().next().value) }
  const put = (sym, pick) => { marks.delete(sym); if (pick) { marks.set(sym, pick); cap(marks) } }
  const tell = (sym) => {
    if (!drawn.has(sym) || drawn.get(sym) === words(marks.get(sym))) return
    // a layer is on this ticker with another row's lines (two trades in one stock): it draws again
    drawn.delete(sym); n += 1
    for (const fn of [...subs]) fn()
  }
  const keep = (sym, pick) => { put(sym, pick); tell(sym) }
  let over = null, waits = '', due = 0   // the pick under the mouse; the one whose stay is counted, in words; its timer
  const on = (sym) => (sym ? [...lanes].filter((l) => l.asked() === sym) : [])
  return {
    register: (lane) => { lanes.add(lane); return () => { lanes.delete(lane) } },
    /** Does this chart name the rows for the security it shows? A name is for every chart on it, so one of them does. */
    speaks: (lane) => on(lane.asked())[0] === lane,
    /** The timeframes of the charts on `sym`: each needs a row's bars before it can hold the row. */
    tfs: (sym) => [...new Set(on(sym).map((l) => l.tf()).filter(Boolean))],
    /** The mouse is on a row that hands the chart `pick` ({ sym, day, lines }), or on none (null). Its ticker back. */
    offer: (pick) => { over = pick; if (pick) put(pick.sym, pick); return pick?.sym || null },
    /** Asked after each `offer`, once the row's own path has started its wait: the row is named first, and both are one drawing. */
    rest: () => {
      const now = over ? `${over.sym} ${words(over)}` : ''
      if (now === waits) return
      clearTimeout(due); waits = now
      const sym = over?.sym
      if (sym) due = setTimeout(() => tell(sym), ROW_HOVER_REST_MS)
    },
    /** A ticker was typed into a chart: it is not the trade the mouse was on, and is drawn without that trade's lines. */
    typed: (sym) => { if (sym) keep(sym, null) },
    /** What a hidden layer on `sym` draws over its candles, or null. Asked while the chart renders. */
    marksOf: (sym) => {
      const pick = marks.get(sym) || null
      drawn.delete(sym); drawn.set(sym, words(pick)); cap(drawn)
      return pick
    },
    /**
     * One chart takes what is picked, IN THE CLICK, as on the Charts page: not in an effect after the board has rendered. `shown()`: its security;
     * `show(sym)`: its switch. ⛔ Subscribed after the chart's own reader of the store: a flip renders at once, and must find the new pick.
     */
    follow: (store, shown, show) => {
      let last = store.get()
      return store.subscribe(() => {
        const pick = store.get()
        if (!pick) return
        for (const l of lanes) l.path.clickCame()
        // the chart that goes keeps what it drew, whatever row of its stock the mouse was on since
        const from = shown()
        if (from && from !== pick.sym) keep(from, last?.sym === from ? last : null)
        last = pick
        keep(pick.sym, pick)
        show(pick.sym)
      })
    },
    subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn) } },
    version: () => n,
  }
}

const boards = new WeakMap()
/** The rows of the board this store belongs to (pages/journal-2-0/lib/boardChart.js createPickStore). */
export function boardRowsOf(store) {
  if (!boards.has(store)) boards.set(store, createBoardRows())
  return boards.get(store)
}
