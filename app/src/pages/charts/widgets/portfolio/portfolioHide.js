// What the member hides (dollars, percentages) is one choice for the Portfolio widget and the "My positions" list: hidden in
// either, it is hidden in both. A Portfolio widget keeps it with its own settings; the list has only this.
// While a Portfolio widget is on the page the strictest one counts; with none there, the last choice does.
import { useEffect, useId, useRef, useSyncExternalStore } from 'react'

const KEY = 'uct.portfolio.hide'
const open = new Map()
const listeners = new Set()
const NOTHING = Object.freeze({ hideUsd: false, hidePct: false, shareUsd: false })
const same = (a, b) => a.hideUsd === b.hideUsd && a.hidePct === b.hidePct && a.shareUsd === b.shareUsd
const clean = (v) => ({ hideUsd: v?.hideUsd === true, hidePct: v?.hidePct === true, shareUsd: v?.shareUsd === true })
function stored() { try { return clean(JSON.parse(localStorage.getItem(KEY) || 'null')) } catch { return NOTHING } }

let now = null
function read() {
  if (!now) now = stored()
  return now
}
function settle() {
  const all = [...open.values()].map((w) => w.has)
  if (!all.length) return
  put({ hideUsd: all.some((v) => v.hideUsd), hidePct: all.some((v) => v.hidePct), shareUsd: all.every((v) => v.shareUsd) })
}
function put(next) {
  if (same(next, read())) return
  now = next
  try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* storage off: this session only */ }
  listeners.forEach((f) => f())
}
const subscribe = (f) => { listeners.add(f); return () => listeners.delete(f) }

export const usePortfolioHide = () => useSyncExternalStore(subscribe, read, () => NOTHING)

/** Changed from the list: { hideUsd | hidePct | shareUsd }. Every Portfolio widget on the page takes it over. */
export function setPortfolioHide(patch) {
  put(clean({ ...read(), ...patch }))
  for (const w of [...open.values()]) w.take(patch)
}

/** A Portfolio widget says what it hides, and how to change it. Taking it off the board leaves the last choice standing. */
export function useSharePortfolioHide({ hideUsd, hidePct, shareUsd }, take) {
  const id = useId()
  const latest = useRef(take)
  useEffect(() => { latest.current = take })
  useEffect(() => { open.set(id, { has: clean({ hideUsd, hidePct, shareUsd }), take: (patch) => latest.current?.(patch) }); settle() }, [id, hideUsd, hidePct, shareUsd])
  useEffect(() => () => { open.delete(id) }, [id])
}
