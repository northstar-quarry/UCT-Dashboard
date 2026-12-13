// app/src/components/chart/engine/instanceSwap.js
//
// ⭐⭐ (2026-12-12) PUT ONE DEFINITION IN ANOTHER'S PLACE: "write it in Pine" on a JavaScript indicator that is on the chart.
// ⚰️ The answer was only ever ADDED, so the two versions were drawn on top of each other.
import { isInstanceTombstone } from '../instanceShape'
import { addInstance, removeInstance, checkInstanceInput } from './instanceControls'
import { getDefinition } from './nativeRegistry'
import { paneOwnKeys } from './displayTarget'
import { PRICE_PANE, VOLUME_PANE, setPaneOrder, storedPaneOrder } from './paneOrder'
import { clearPaneSize, setPaneSizes, storedPaneSizes } from './paneSizes'

const live = (cs, defId) => (Array.isArray(cs?.indicatorInstances) ? cs.indicatorInstances : [])
  .filter((i) => i && typeof i === 'object' && i.defId === defId && !isInstanceTombstone(i))

/** Is this definition drawn on the chart these settings describe? */
export const isOnChart = (cs, defId) => !!defId && live(cs, defId).length > 0

const defOf = (registry, defId) => (registry && typeof registry.getDefinition === 'function' ? registry.getDefinition(defId) : null) || getDefinition(defId)
const targetOf = (registry, defId) => {
  const def = defOf(registry, defId)
  return def && def.placement ? def.placement.target : undefined
}

/**
 * ⭐⭐ (2026-12-12, plan S4) THE MEMBER'S SETTINGS SURVIVE AN EDIT: each value the old instance holds for a setting the new
 * definition still declares under the SAME key and kind (an int and a float are one), and that the new one admits (`checkInstanceInput`: its options,
 * its bounds). A setting the edit removed, retyped or narrowed past the value starts at its new default.
 */
export function carriedInputs(oldInputs, fromDef, toDef) {
  const out = {}
  if (!oldInputs || typeof oldInputs !== 'object' || !fromDef || !toDef) return out
  // (a whole number and a number are one kind: a length that became a float keeps its value)
  const typeIn = (def, key) => {
    const spec = (Array.isArray(def.inputs) ? def.inputs : []).find((x) => x && x.key === key)
    return !spec ? null : spec.type === 'int' || spec.type === 'float' ? 'number' : spec.type
  }
  for (const [key, value] of Object.entries(oldInputs)) {
    const was = typeIn(fromDef, key)
    if (!was || was !== typeIn(toDef, key)) continue
    const ok = checkInstanceInput(toDef, key, value)
    if (ok.ok) out[key] = ok.value
  }
  return out
}

/**
 * Each live instance of `fromDefId` goes and `toDefId` takes its place: its pane's slot and height, its side of the candles,
 * where the member moved it, and whether it is hidden.
 * ⛔ NOT by list position: every write re-sorts the list by definition. A pane's place and height are kept by instance id.
 * ⭐⭐ (2026-12-12, plan S4) The old one's input values come along where the new one declares the same setting
 * (`carriedInputs`); the rest stay behind. Its definition stays saved.
 * @returns {object} the next settings, or `cs` UNCHANGED when `fromDefId` is not on the chart or `toDefId` does not resolve
 */
export function swapInstances(cs, fromDefId, toDefId, registry) {
  if (fromDefId === toDefId || !isOnChart(cs, fromDefId)) return cs
  const sameHome = targetOf(registry, fromDefId) === targetOf(registry, toDefId)
  let out = cs
  for (const old of live(cs, fromDefId)) {
    const added = addInstance(out, toDefId, registry)
    if (added === out) return cs
    const known = new Set(out.indicatorInstances.map((i) => i && i.instanceId))
    const { instanceId } = added.indicatorInstances.find((i) => i && !known.has(i.instanceId))
    const { position } = old.placement || {}
    const kept = sameHome ? old.placement : (position ? { position } : null)
    const carried = carriedInputs(old.inputs, defOf(registry, fromDefId), defOf(registry, toDefId))
    const placed = added.indicatorInstances.map((i) => (i && i.instanceId === instanceId
      ? { ...i, hidden: old.hidden === true, ...(kept ? { placement: { ...(i.placement || {}), ...kept } } : {}),
        ...(Object.keys(carried).length ? { inputs: { ...(i.inputs || {}), ...carried } } : {}) } : i))
    const stored = storedPaneOrder(out)
    const order = stored.length ? stored : [PRICE_PANE, VOLUME_PANE, ...paneOwnKeys(out.indicatorInstances, out)]
    const share = storedPaneSizes(out)[old.instanceId]
    out = removeInstance({ ...added, indicatorInstances: placed }, old.instanceId, registry)
    if (order.includes(old.instanceId)) out = setPaneOrder(out, order.map((k) => (k === old.instanceId ? instanceId : k)))
    if (share) out = setPaneSizes(clearPaneSize(out, old.instanceId), { [instanceId]: share })
  }
  return out
}
