// app/src/pages/charts/grid/useDeviceAdmission.js
//
// (2026-12-10) A cell whose first paint comes from this computer's device store does not wait in the grid's mount queue
// (useStaggeredMount). The queue bounds the server reads a group switch fires at once; a device read is one worker read,
// and the chart paints from it. Each cell still waiting is read from the device once; where that copy paints by the device
// store's own rule AND covers a view, the cell is mounted at once, holding no slot. Anything else keeps its place.
// (Once shown, such a chart still asks the server for its newest rows, as every chart on screen does.)
import { useEffect, useRef } from 'react'
import { BARSTORE } from '../../../components/chart/barStoreSwitch'
import { deviceStoreEnabled } from '../../../data/deviceStore/switch'
import { COVER_ROWS } from '../../../data/barStore/coverRows'
import { deviceWarm, devicePaints, heldRows } from '../../../data/barStore/prefetch'

const keyOf = (c) => `${c.id}::${c.sym}`

/** Does the device's copy paint (sym, tf) whole now? Any doubt: no. */
export function devicePaintsWhole(sym, tf) {
  if (!BARSTORE || !deviceStoreEnabled()) return false
  try { return devicePaints(sym, tf) === true && (heldRows(sym, tf, { upTo: COVER_ROWS }) || 0) >= COVER_ROWS } catch { return false }
}

/**
 * @param {{id, sym, tf}[]} cells
 * @param {Set<string>} mountedIds    the queue's admitted `${id}::${sym}` keys
 * @param {(key: string) => void} admitFree
 */
export default function useDeviceAdmission(cells, mountedIds, admitFree) {
  const askedRef = useRef(new Set())   // the waiting cells read already: one read per wait
  useEffect(() => {
    if (!BARSTORE || !deviceStoreEnabled()) return
    const waiting = (cells || []).filter((c) => c && c.sym && !mountedIds.has(keyOf(c)))
    const ids = new Set(waiting.map((c) => `${keyOf(c)}|${c.tf}`))
    for (const id of askedRef.current) if (!ids.has(id)) askedRef.current.delete(id)
    for (const c of waiting) {
      const id = `${keyOf(c)}|${c.tf}`
      if (askedRef.current.has(id)) continue
      askedRef.current.add(id)
      // (`admitFree` ignores a cell that stopped waiting meanwhile)
      const look = () => { if (askedRef.current.has(id) && devicePaintsWhole(c.sym, c.tf)) admitFree(keyOf(c)) }
      try { Promise.resolve(deviceWarm(c.sym, c.tf)).then(look, () => {}) } catch { /* it keeps its place */ }
    }
  }, [cells, mountedIds, admitFree])
}
