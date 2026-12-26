// Is there room to show something above the report panel's text box without moving the box (2026-12-26)?
//   the card, a modal    always: a wide window, and a real keyboard
//   a sheet              only while no soft keyboard is over the page: with one up, a phone has no room above the
//                        box, and what was added there would push the words under the keyboard
// Read from the visual viewport (what is left of the window above a soft keyboard), followed as it changes.
import { useSyncExternalStore } from 'react'

/** A visual viewport at least this tall has no keyboard over it (or belongs to a tablet). */
export const ROOMY_HEIGHT = 560

const viewport = () => (typeof window !== 'undefined' ? window.visualViewport : null)
const subscribe = (fn) => {
  const vv = viewport()
  if (!vv || typeof vv.addEventListener !== 'function') return () => {}
  vv.addEventListener('resize', fn)
  return () => vv.removeEventListener('resize', fn)
}
const tallEnough = () => {
  const vv = viewport()
  const h = vv ? Number(vv.height) : typeof window !== 'undefined' ? Number(window.innerHeight) : 0
  return !(h > 0) || h >= ROOMY_HEIGHT
}

export default function useRoomAbove(layout) {
  const tall = useSyncExternalStore(subscribe, tallEnough, () => true)
  return layout === 'card' || layout === 'modal' || tall
}
