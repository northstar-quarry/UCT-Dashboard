// State that outlives the piece of the page that shows it. The cards of one slot and the parts of the Compass page are taken down
// when another one is opened. What was half typed there went with them, and so did the word that something was being written: a
// second press then asked for it a second time (2026-12-28).
//   - In memory only, under a name that holds the account, the day or the trade it belongs to. Gone after a reload and at sign-out.
//   - The setter goes on working after the piece was taken down: work that ends later is seen when the piece is opened again.
//   - What need not outlive the piece that showed it is let go as that piece goes (`leave`): "You did not trade today" stood there until
//     midnight, on a day the member had traded since (2026-12-29).
//   - The page does not reload itself over the rest, as it is gone after a reload (lib/quietReload.js, 2027-01-01).
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { addReloadCheck } from '../../../lib/reloadHolds'

const held = new Map()           // name -> { value, rest }: `rest()`, would anything of it stay if its piece went now?
const watching = new Set()
const tell = () => { for (const f of watching) f() }
const watch = (f) => { watching.add(f); return () => { watching.delete(f) } }

export function forgetOutliving() { held.clear(); tell() }
if (typeof window !== 'undefined') window.addEventListener('uct:signed-out', forgetOutliving)
addReloadCheck(() => ([...held.values()].some((one) => one.rest()) ? 'words or an answer in the journal' : null))

/** `useState(empty)` under a `name`. `empty` is one and the same value at every draw; setting it lets go of the entry. `leave(value)`: what
 *  is kept of it when the piece goes, or shows another name. One and the same function at every draw as well. */
export default function useOutliving(name, empty = null, leave = null) {
  const value = useSyncExternalStore(watch, () => (held.has(name) ? held.get(name).value : empty))
  const set = useCallback((next) => {
    const was = held.has(name) ? held.get(name).value : empty
    const now = typeof next === 'function' ? next(was) : next
    if (Object.is(now, was)) return
    if (Object.is(now, empty)) held.delete(name)
    // (an emptied box is an object of its own: compared by what it says)
    else held.set(name, { value: now, rest: () => JSON.stringify(leave ? leave(now) : now) !== JSON.stringify(empty) })
    tell()
  }, [name, empty, leave])
  useEffect(() => (leave ? () => set(leave) : undefined), [set, leave])
  return [value, set]
}
