// What a floating list window (View Holdings, Custom-Period Sort) needs from the chart it was opened on: the colour
// group it is linked to, its look, and where it sits. Each chart widget publishes its own under its per-mount id, so an
// open window follows a later change (the chart's dot, its theme) without the board re-rendering for it.
import { useState, useSyncExternalStore } from 'react'

const links = new Map()      // chart id -> { group, look, rect() }
const listeners = new Set()
const tell = () => { for (const l of [...listeners]) l() }

export function publishChartLink(id, link) {
  if (!id) return () => {}
  links.set(id, link)
  tell()
  // only this publish is taken back: a newer one of the same chart stays
  return () => { if (links.get(id) === link) { links.delete(id); tell() } }
}

export const readChartLink = (id) => (id ? links.get(id) || null : null)

const subscribe = (l) => { listeners.add(l); return () => { listeners.delete(l) } }

/** The chart's link now. A chart that went away keeps its last one, so the open window neither jumps nor changes colour. */
export function useChartLink(id) {
  const now = useSyncExternalStore(subscribe, () => readChartLink(id))
  const [held, setHeld] = useState({ id, link: now })
  if (now && now !== held.link) setHeld({ id, link: now })
  return now || (held.id === id ? held.link : null)
}
