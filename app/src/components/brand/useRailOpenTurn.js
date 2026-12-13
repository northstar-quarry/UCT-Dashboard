// The sidebar compass turns once when the rail opens (owner 2026-12-13: "spin every time you open the side menu",
// not on a timer) and it starts THE MOMENT the mouse touches the rail (owner, same day: "as soon as your mouse even
// touches the sidebar"), not after the rail's own hover-intent delay, so the turn and the rail move together.
//   - a mouse entering the rail turns it at once
//   - after it leaves, the rail must stay untouched COOLDOWN_MS before the next entry turns it again, so brushing
//     back and forth across the rail never makes it flicker through turns
//   - touch never turns it (a tap is navigating)
import { useCallback, useRef, useState } from 'react'

export const RAIL_TURN_COOLDOWN_MS = 2000

/** Returns `{ turnKey, onPointerEnter, onPointerLeave }` for the rail element. */
export default function useRailOpenTurn(now = () => performance.now()) {
  const [turnKey, setTurnKey] = useState(0)
  const inside = useRef(false)
  const leftAt = useRef(-Infinity)

  const onPointerEnter = useCallback((e) => {
    if (e?.pointerType && e.pointerType !== 'mouse') return
    if (inside.current) return
    inside.current = true
    if (now() - leftAt.current >= RAIL_TURN_COOLDOWN_MS) setTurnKey((k) => k + 1)
  }, [now])

  const onPointerLeave = useCallback((e) => {
    if (e?.pointerType && e.pointerType !== 'mouse') return
    if (!inside.current) return
    inside.current = false
    leftAt.current = now()
  }, [now])

  return { turnKey, onPointerEnter, onPointerLeave }
}
