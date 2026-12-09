// app/src/lib/useReloadHold.js — hold every automatic reload while `active` (lib/reloadHolds.js, lib/quietReload.js).
import { useEffect } from 'react'
import { holdReload } from './reloadHolds'

/** While `active` is truthy, no quiet reload happens (`reason` names what it would lose). Released on false or unmount. */
export function useReloadHold(active, reason) {
  useEffect(() => (active ? holdReload(reason) : undefined), [active, reason])
}
