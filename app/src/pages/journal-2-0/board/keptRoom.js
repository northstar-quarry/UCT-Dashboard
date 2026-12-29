// The room a piece of a board took last time on this device, held from the first paint until the piece has its data.
// A piece's height is known only once its data is in, so everything under it used to move when it arrived: a phone's
// column of cards, and the board under the lines that come before it. Heights only, and only on this device.
import { useCallback, useEffect, useRef, useState } from 'react'

export const ROOM_KEY = 'uct.journal.room'
export const SETTLED_MS = 5000      // by now a piece has its data, or it is not coming
const MOST = 120                    // pieces remembered; the oldest goes first
const TALLEST = 6000

let mem = null
function all() {
  if (mem) return mem
  try { const v = JSON.parse(window.localStorage.getItem(ROOM_KEY)); mem = v && typeof v === 'object' && !Array.isArray(v) ? v : {} } catch { mem = {} }
  return mem
}
/** Read again from storage (tests). */
export const forgetRooms = () => { mem = null }

export function roomOf(id) {
  const px = all()[id]
  return Number.isFinite(px) && px > 0 && px <= TALLEST ? px : 0
}

export function keepRoom(id, px) {
  const next = Math.round(px) || 0
  if ((all()[id] || 0) === next) return
  const { [id]: _old, ...rest } = all()
  mem = Object.fromEntries((next > 0 ? [...Object.entries(rest), [id, next]] : Object.entries(rest)).slice(-MOST))
  try { window.localStorage.setItem(ROOM_KEY, JSON.stringify(mem)) } catch { /* private mode: held for this visit only */ }
}

/** `[ref, held, settle]`: put `ref` on the piece and `held` (px, 0 for none) as its minimum height. It is let go, and
 *  the piece's own height remembered, after SETTLED_MS or as soon as `settle()` says the piece is complete. `first`: what a
 *  piece this device has not seen yet starts from. The line of a failure is not a height to expect next time. */
export default function useKeptRoom(id, first = 0) {
  const ref = useRef(null)
  const [held, setHeld] = useState(() => ({ id, px: roomOf(id) || first }))
  const settle = useCallback(() => {
    const el = ref.current
    if (!el) return
    const was = el.style.minHeight
    el.style.minHeight = ''
    if (!el.querySelector('[data-load-failed]')) keepRoom(id, el.offsetHeight)
    el.style.minHeight = was
    setHeld(h => (h.px ? { id, px: 0 } : h))
  }, [id])
  useEffect(() => {
    const t = setTimeout(settle, SETTLED_MS)
    return () => clearTimeout(t)
  }, [settle])
  return [ref, held.id === id ? held.px : 0, settle]
}
