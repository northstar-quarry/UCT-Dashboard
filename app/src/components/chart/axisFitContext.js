import { createContext } from 'react'

// Owner 2026-12-23: on the /charts board (Workspace and Multi Chart) the price axis hugs its labels — no fixed 76 px
// column with empty space right of the prices. The column sizes to the labels the chart actually shows (the library's
// own fit) and still only widens within a symbol (StockChart's axis ratchet), so a live tick cannot shake it.
// Everywhere else (screener, popups, the agent) keeps the pinned width (chart/axisWidth.js). Default: off.
export const AxisFitContext = createContext(false)

/**
 * Owner 2026-12-23 (crosshair sync): charts that sit side by side and share a crosshair must also share ONE price-axis
 * width, or the same date lands at a different x on each (a $45 stock's labels are narrower than a $1,234 one's).
 * The Multi Chart grid provides one of these: every chart reports the width its axis needs, all of them draw at the
 * widest. The grid makes a NEW one whenever the set of symbols changes, so a page of cheaper stocks can shrink back.
 */
export const AxisShareContext = createContext(null)

export function createAxisShare() {
  const widths = new Map()
  const subs = new Set()
  let max = 0
  const publish = () => {
    let m = 0
    for (const w of widths.values()) if (w > m) m = w
    if (m === max) return
    max = m
    for (const f of subs) { try { f(max) } catch { /* one chart's failure never stops the rest */ } }
  }
  return {
    // A chart's width only GROWS within one share (the axis ratchet: a live tick can never shake the column narrower and
    // back); a new share (new symbols) starts from nothing, so the column can shrink there.
    report(id, w) { if (Number.isFinite(w) && w > (widths.get(id) || 0)) { widths.set(id, Math.ceil(w)); publish() } },
    drop(id) { if (widths.delete(id)) publish() },
    get: () => max,
    subscribe(f) { subs.add(f); return () => { subs.delete(f) } },
  }
}

/**
 * ⚡ (2026-12-30) THE SAME ONE WIDTH FROM A SHARE THAT LASTS (pressSwitch `uct.grid.axisKeep`). A new share for a new ticker is a new
 * context value, so every chart of the grid rendered again and set its column to nothing and back, in the press that changed one
 * of them. This one stays: only the chart whose ticker changed measures again, and the others hear of it when the column moves.
 *
 * The column is as wide as the widest chart asked for. A chart no wider than the column is drawn at the column's width, so it can
 * only say when it needs MORE. So the column shrinks as it always did, by asking everybody afresh, and that is needed only when
 * the chart that set the width shows another ticker or is gone.
 *
 * ⚡ (2027-01-01, pressSwitch `uct.grid.axisStill`) `still`: ...AND NOT WHILE ANYBODY LOOKS. Asked afresh, every chart is drawn at its
 * own width first and at the widest one's a frame later: the press that took the widest ticker off the grid moved its own new
 * picture, and the other cells' too. The column now stands as it is, and narrows when the page is in the background (`settle`).
 */
export function createKeptAxisShare({ still = false } = {}) {
  const subs = new Set()
  let max = 0
  let widest = null   // the chart that set `max`
  let due = false     // it is gone, and the column may be wider than anybody needs
  const tell = (again) => { for (const f of [...subs]) { try { f(max, again) } catch { /* one chart's failure never stops the rest */ } } }
  const left = (id) => {
    if (id !== widest) return
    widest = null
    if (still) due = true
    else { max = 0; tell(true) }
  }
  return {
    report(id, w) { if (Number.isFinite(w) && w > max) { max = Math.ceil(w); widest = id; due = false; tell(false) } },
    /** The chart shows another ticker: what it asked for before no longer counts. */
    changed: left,
    drop: left,
    get: () => max,
    /** Nobody sees the grid: the column takes the width its charts need now, all in this call. */
    settle() { if (due) { due = false; max = 0; tell('now') } },
    /** `f(width, again)`: draw at `width`; `again`: and say anew what your own labels need ('now': before you return). */
    subscribe(f) { subs.add(f); return () => { subs.delete(f); if (still && !subs.size) { max = 0; widest = null; due = false } } },
  }
}

/** Settle the grid's column once the page has been in the background for a second. Returns the stop. */
export function settleWhenHidden(share) {
  const hidden = () => document.visibilityState === 'hidden'
  let t = 0
  const look = () => { clearTimeout(t); if (hidden()) t = setTimeout(() => { if (hidden()) share.settle?.() }, 1000) }
  document.addEventListener('visibilitychange', look)
  return () => { clearTimeout(t); document.removeEventListener('visibilitychange', look) }
}
