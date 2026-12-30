// A link can name one piece of a page: the day's recap (`?part=day`), the closed trades (`?seg=closed`). The piece is opened by the board
// (sections.js) or by Compass itself; here it is brought into sight. In a phone's one column it stands under everything before it, and
// "Read recap" ended on the chat with the recap below the screen (2026-12-29).
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'
import { watchSize } from '../lib/watchers'

// What stands above it is still growing as its figures come in, so it is held in sight for a moment, or until the member moves the page.
const HELD_MS = 3000
const MOVES = ['wheel', 'touchstart', 'pointerdown']

/** The address the member arrived at by a link: `{ key, search }`. Null after Back or a reload, which go to where they were on the page
 *  (Layout.jsx keeps that place). A page tidying its own address (a REPLACE on the same path) is not an arrival. */
export function useArrival() {
  const { key, pathname, search } = useLocation()
  const type = useNavigationType()
  const now = () => ({ key, pathname, asked: type !== 'POP' || key === 'default' ? { key, search } : null })
  const [came, setCame] = useState(now)
  if (came.key !== key) setCame(type === 'REPLACE' && came.pathname === pathname ? { ...came, key } : now())
  return came.asked
}

/** `named`: the key of the arrival that asks for the piece in `ref`, or null. Each arrival is answered once, and only when the piece
 *  begins in the lower half of the window or under it. */
export default function useNamedPiece(ref, named) {
  const answered = useRef(null)
  useEffect(() => {
    const el = ref.current
    if (!named || !el || answered.current === named) return undefined
    const show = () => { if (el.getBoundingClientRect().top > window.innerHeight / 2) el.scrollIntoView?.({ block: 'start' }) }
    const stop = () => { answered.current = named; off() }
    const held = setTimeout(stop, HELD_MS)
    const off = () => { clearTimeout(held); unwatch(); MOVES.forEach(m => window.removeEventListener(m, stop)) }
    show()
    const unwatch = watchSize(el.closest('[data-jboard]') || el.parentElement, show)
    MOVES.forEach(m => window.addEventListener(m, stop, { passive: true }))
    return off
  }, [ref, named])
}
