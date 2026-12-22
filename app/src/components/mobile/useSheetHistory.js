import { useEffect, useLayoutEffect, useRef } from 'react'

/* useSheetHistory — Back closes the top-most open sheet first (top-tier audit #1, 2026-12-22).
 *
 * Each open sheet owns ONE history entry, pushed on open at the same URL (a copy of the router's state plus a marker,
 * so the router's `idx`/`key` are unchanged). Android's back button (Capacitor: WebView.goBack), the iOS edge-swipe
 * and a desktop browser's Back then pop that entry, and the `popstate` closes the sheet instead of leaving the page.
 * Nested sheets unwind one per Back.
 *
 * Closed any other way (×, Escape, backdrop, drag, a row that navigates): the sheet pops its own entry, but ONLY while
 * that entry is still the top of history. When a navigation was pushed over it (a menu row: onClose(); navigate(to)),
 * the entry is left where it is, and is skipped when Back (or Forward) later walks onto it, so it never costs the
 * member an extra press.
 *
 * ⛔ A pop that only removes a sheet entry (same URL) is hidden from the router (capture listener,
 *    stopImmediatePropagation), so nothing re-renders for a location that did not change.
 * ⛔ Pushes wait while a back we sent is in flight: close-A-open-B in one tap would otherwise have the late back pop
 *    B's fresh entry.
 * ⛔ Only TRUSTED pops count: the Notebook's link door dispatches a synthetic popstate after its own pushState.
 */

const KEY = '__uctSheet'
const DOC = Math.random().toString(36).slice(2, 10)
const LOST_POP_MS = 1500     // a pop we sent that never arrived stops holding pushes back
const NO_FORWARD_MS = 400    // a forward skip with nothing ahead: step back off the left-behind entry instead
let seq = 0
const open = []              // live sheets, open order: { id, idx, under, url, close, pushed, done }
let owed = 0                 // backs decided this tick, sent as one go(-n) in a microtask
let exposed = 0              // the marker the top of history will carry once the owed backs land
const pending = []           // pops we sent, oldest first: { hide, fwd }
let timer = 0
let last = null              // the position last seen: [idx, sheet id]

const win = () => (typeof window !== 'undefined' ? window : null)
const idOf = (s) => (s && typeof s === 'object' && s[KEY] && s[KEY].doc === DOC ? s[KEY].id : 0)
const posOf = (s) => [s && typeof s.idx === 'number' ? s.idx : 0, idOf(s)]
const before = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])
const here = () => { const l = win().location; return l.pathname + l.search + l.hash }
const leftBehind = (id) => id > 0 && !open.some((e) => e.pushed && e.id === id)

function push(e) {
  if (owed || pending.length) return // flushed when our pops land
  const h = win().history
  const st = h.state
  e.idx = posOf(st)[0]
  e.under = idOf(st)
  e.url = here()
  e.pushed = true
  h.pushState({ ...(st && typeof st === 'object' ? st : null), [KEY]: { doc: DOC, id: e.id } }, '')
  last = [e.idx, e.id]
}

function flush() { for (const e of open) if (!e.pushed) push(e) }

function expect(op) {
  pending.push(op)
  clearTimeout(timer)
  timer = setTimeout(() => {
    const wasForward = pending.some((p) => p.fwd)
    pending.length = 0
    const h = win()?.history
    if (wasForward && h && leftBehind(idOf(h.state))) { expect({ hide: true }); h.back(); return }
    flush()
  }, op.fwd ? NO_FORWARD_MS : LOST_POP_MS)
}

function sendBack() {
  const n = owed
  owed = 0
  if (!n) return
  expect({ hide: true })
  win().history.go(-n)
}

function release(e) {
  const i = open.indexOf(e)
  if (i < 0) return
  open.splice(i, 1)
  if (!e.pushed || e.done) { if (!pending.length && !owed) flush(); return }
  const top = owed ? exposed : (pending.length ? -1 : idOf(win().history.state))
  if (top !== e.id) return // something sits on its entry: left behind, skipped when walked onto
  exposed = e.under
  if (!owed++) queueMicrotask(sendBack)
}

function onPop(ev) {
  if (!ev.isTrusted) return
  const h = win().history
  const st = h.state
  const url = here()
  const pos = posOf(st)
  const op = pending.shift()
  if (!pending.length) clearTimeout(timer)
  let closed = 0
  let sameUrl = true
  // Sheets whose entry this pop removed (or whose page it left): close them, top first, with no back of their own.
  for (let i = open.length - 1; i >= 0; i--) {
    const e = open[i]
    if (!e.pushed || e.done || !(before(pos, [e.idx, e.id]) || e.url !== url)) continue
    e.done = true
    closed++
    if (e.url !== url) sameUrl = false
    e.close()
  }
  const prev = last
  last = pos
  if (op ? op.hide : (closed && sameUrl)) ev.stopImmediatePropagation()
  if (leftBehind(pos[1])) {
    // An entry a closed sheet left behind: step over it the way the member was going.
    const forward = prev && before(prev, pos)
    expect({ hide: !forward, fwd: forward })
    if (forward) h.forward(); else h.back()
    return
  }
  if (!pending.length) flush()
}

if (win()?.addEventListener) win().addEventListener('popstate', onPop, true)

/** One history entry while `isOpen`; Back closes it by calling `onClose`. */
export default function useSheetHistory(isOpen, onClose) {
  const closeRef = useRef(onClose)
  useLayoutEffect(() => { closeRef.current = onClose }, [onClose])
  useEffect(() => {
    if (!isOpen || !win()?.history?.pushState) return undefined
    const e = { id: ++seq, close: () => closeRef.current?.() }
    open.push(e)
    push(e)
    return () => release(e)
  }, [isOpen])
}

/** Test seam: forget every sheet (module state outlives a test). */
export function __resetSheetHistory() {
  open.length = 0; pending.length = 0; owed = 0; exposed = 0; last = null; clearTimeout(timer)
}
