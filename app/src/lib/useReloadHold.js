// app/src/lib/useReloadHold.js — hold every automatic reload while `active` (lib/reloadHolds.js, lib/quietReload.js).
import { useEffect } from 'react'
import { holdReload, markFieldsSaved } from './reloadHolds'

/** While `active` is truthy, no quiet reload happens (`reason` names what it would lose). Released on false or unmount. */
export function useReloadHold(active, reason) {
  useEffect(() => (active ? holdReload(reason) : undefined), [active, reason])
}

/** An autosaving editor says its fields are saved: once `saved` turns true, the text typed inside `rootRef.current`
 *  stops holding (lib/reloadHolds.js, the generic hold) until it is typed into again. */
export function useFieldsSaved(rootRef, saved) {
  useEffect(() => { if (saved) markFieldsSaved(rootRef?.current) }, [saved, rootRef])
}
