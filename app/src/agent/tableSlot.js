// "Open as a table" (2026-12-27): a screen the Agent ran, on its way to the Terminal's own TABLE panel. The answer's own link
// (`/screener?s=<spec>` or `?savedScreen=<id>`) is what is handed over, so the table holds exactly the screen the member was shown.
//
//   setTableOpener(fn)    the page that can open one says so while it is on screen; the button shows only then
//   handTable / takeTable the link, once, in memory (like sayQueue.js): never stored, so a reload opens nothing
// ⛔ Only the Agent panel's chunk and the Terminal import this (never AgentProvider: it is on every page's first open).
import { useSyncExternalStore } from 'react'

const KEEP_MS = 60_000
let opener = null
let waiting = null
let since = 0
const watching = new Set()
const taking = new Set()

export function setTableOpener(fn) {
  opener = fn
  for (const w of [...watching]) w()
  return () => { if (opener === fn) { opener = null; for (const w of [...watching]) w() } }
}
const watch = (fn) => { watching.add(fn); return () => watching.delete(fn) }
/** The page's opener, or null when no page on screen has one. */
export const useTableOpener = () => useSyncExternalStore(watch, () => opener, () => null)

/** The screen a link carries: { id } for a saved one, { spec } for one just run, or null. A link that leaves a condition out says so in
 *  its label ("without …"): that is not the screen the member was shown, so it is never offered as a table. */
export function tableLink(link) {
  if (link?.label !== 'Open in Screener' || typeof link.href !== 'string') return null
  const m = /^\/screener\?(s|savedScreen)=([A-Za-z0-9_-]+)$/.exec(link.href)
  if (!m) return null
  return m[1] === 's' ? { spec: m[2] } : /^\d{1,9}$/.test(m[2]) ? { id: Number(m[2]) } : null
}

export function handTable(spec) {
  waiting = spec
  since = Date.now()
  for (const take of [...taking]) if (waiting != null) take()
}
export function takeTable() {
  const s = Date.now() - since <= KEEP_MS ? waiting : null
  waiting = null
  return s
}
export function onTable(fn) {
  taking.add(fn)
  return () => taking.delete(fn)
}
