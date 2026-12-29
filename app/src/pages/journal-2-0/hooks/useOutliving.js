// State that outlives the piece of the page that shows it. The cards of one slot and the parts of the Compass page are taken down
// when another one is opened. What was half typed there went with them, and so did the word that something was being written: a
// second press then asked for it a second time (2026-12-28).
//   - In memory only, under a name that holds the account, the day or the trade it belongs to. Gone after a reload and at sign-out.
//   - The setter goes on working after the piece was taken down: work that ends later is seen when the piece is opened again.
import { useCallback, useSyncExternalStore } from 'react'

const held = new Map()
const watching = new Set()
const tell = () => { for (const f of watching) f() }
const watch = (f) => { watching.add(f); return () => { watching.delete(f) } }

export function forgetOutliving() { held.clear(); tell() }
if (typeof window !== 'undefined') window.addEventListener('uct:signed-out', forgetOutliving)

/** `useState(empty)` under a `name`. `empty` is one and the same value at every draw; setting it lets go of the entry. */
export default function useOutliving(name, empty = null) {
  const value = useSyncExternalStore(watch, () => (held.has(name) ? held.get(name) : empty))
  const set = useCallback((next) => {
    const was = held.has(name) ? held.get(name) : empty
    const now = typeof next === 'function' ? next(was) : next
    if (Object.is(now, was)) return
    if (Object.is(now, empty)) held.delete(name)
    else held.set(name, now)
    tell()
  }, [name, empty])
  return [value, set]
}
