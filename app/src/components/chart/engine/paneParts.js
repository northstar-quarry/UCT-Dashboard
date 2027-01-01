// app/src/components/chart/engine/paneParts.js
//
// ⭐⭐ ONE INDICATOR, MANY PANES (2026-12-12, plan V1): an output may name the pane it draws in (`plots[].pane`), the way
// TradingView's `force_overlay` puts one part of a script on the price chart. One JavaScript indicator can then draw a
// line on the candles AND an oscillator in its own pane (and a second own pane), where it used to need a companion.
//
//   * ⛔ A STORED DOCUMENT IS NEVER CHANGED. A plot with no `pane` draws where its indicator does (`placement.target`), so
//     every saved indicator reads exactly as before: `panePartsOf` answers `[]` for it and nothing here touches it.
//   * ⭐ THE CHART DRAWS A MULTI-PANE INDICATOR AS ONE INSTANCE PER PANE (`expandPaneParts`), each over a PART definition
//     (`partDefinition`: the plots of that pane, the placement of that pane). Every existing piece (the pane layout, the
//     binder, the legend, pane order and pane sizes) then handles a part as the ordinary instance it already handles.
//     The part in the indicator's own pane keeps the instance's id, so its stored pane size and order are kept.
//   * ⛔ ONE RUN, NEVER ONE PER PANE. A part's columns are its whole indicator's (`nativeRegistry.computeFor` computes the
//     whole and hands each part the same record); only the part in the indicator's home pane carries the drawings,
//     except those a price-chart program asked for in its own pane by name (`partDrawings`).
//   * Per-pane visibility is `presentation.hiddenPanes` on the stored instance (`instanceControls.setInstancePaneHidden`);
//     pane order is the chart's ordinary `cs.paneOrder`, keyed by each part's pane key (`partInstanceId`).
//
// ⛔ A LEAF: no engine imports (the registry, the layout and the settings panel all read it).

/** The panes an output may name. `own` is the indicator's own pane; `own2`..`own4` are further own panes. ⭐⭐ (2026-12-31,
 *  edit_followup-029: "put the columns on the price pane at the bottom") `under` is the foot of the price chart, on an
 *  invisible scale of its own (`placement.js::UNDER_SCALE_MARGINS`), as volume bars stand there: ⚰️ on the candles' own
 *  scale a score of 0 to 5 under a $500 stock is off the chart, so it was built as a row of dots. */
export const PANE_PARTS = Object.freeze(['price', 'own', 'own2', 'own3', 'own4', 'under'])
/** The parts drawn on the price chart's own pane: they have no pane to move or to size. */
export const onPriceChart = (part) => part === 'price' || part === 'under'
/** What each pane is called in the settings panel. */
export const PANE_PART_LABELS = Object.freeze({ price: 'Price chart', own: 'Own pane', own2: 'Pane 2', own3: 'Pane 3', own4: 'Pane 4', under: 'Under the candles' })
const MARK = '~'
const WHOLE = Symbol.for('uct.panePart.whole')

const isPart = (p) => typeof p === 'string' && PANE_PARTS.includes(p)

/** The pane an indicator draws in when an output names none. */
export function homePartOf(def) {
  return def && def.placement && def.placement.target === 'price' ? 'price' : 'own'
}

/** The pane one plot (or paint) draws in. */
export function plotPartOf(plot, def) {
  return plot && isPart(plot.pane) ? plot.pane : homePartOf(def)
}

const _parts = new WeakMap()
/** The panes a definition draws in, its own first, then in `PANE_PARTS` order; `[]` when it draws in one pane only. */
export function panePartsOf(def) {
  if (!def || typeof def !== 'object') return []
  const hit = _parts.get(def)
  if (hit) return hit
  let parts = []
  const plots = Array.isArray(def.plots) ? def.plots : []
  if (plots.some((p) => p && isPart(p.pane))) {
    const home = homePartOf(def)
    const used = new Set([home])
    for (const p of plots) if (p) used.add(plotPartOf(p, def))
    if (used.size > 1) parts = [home, ...PANE_PARTS.filter((p) => p !== home && used.has(p))]
  }
  parts = Object.freeze(parts)
  _parts.set(def, parts)
  return parts
}

export function isMultiPane(def) { return panePartsOf(def).length > 1 }

/** A part's definition id / pane key. */
export function partDefId(defId, part) { return `${defId}${MARK}${part}` }
export function partInstanceId(instanceId, part) { return `${instanceId}${MARK}${part}` }

/** `{base, part}` for a part id (definition or instance), or null. */
export function parsePartId(id) {
  if (typeof id !== 'string') return null
  const at = id.lastIndexOf(MARK)
  if (at <= 0) return null
  const part = id.slice(at + 1)
  return isPart(part) ? { base: id.slice(0, at), part } : null
}

const _partDefs = new WeakMap()
/**
 * The definition of one pane of a multi-pane definition: its plots and paints in that pane, that pane's placement, and
 * `partOf: {defId, part, home}`. Memoised per definition object, so a part is the same object on every read. null when
 * `def` does not draw in `part`.
 */
export function partDefinition(def, part) {
  if (!panePartsOf(def).includes(part)) return null
  let byPart = _partDefs.get(def)
  if (!byPart) { byPart = new Map(); _partDefs.set(def, byPart) }
  if (byPart.has(part)) return byPart.get(part)
  const home = part === homePartOf(def)
  const mine = (p) => p && plotPartOf(p, def) === part
  const height = def.placement && def.placement.pane && def.placement.pane.height
  const placement = home ? def.placement
    : part === 'price' ? { target: 'price' }
      : part === 'under' ? { target: 'price', ownScale: true }
      : { target: 'pane', pane: { height: typeof height === 'number' ? height : 0.2 } }
  const out = { ...def, id: partDefId(def.id, part), placement, plots: (def.plots || []).filter(mine),
    ...(Array.isArray(def.paints) ? { paints: def.paints.filter(mine) } : {}),
    partOf: Object.freeze({ defId: def.id, part, home }) }
  Object.defineProperty(out, WHOLE, { value: def, enumerable: false })
  byPart.set(part, out)
  return out
}

/** Every part definition of `def` (none for a single-pane one). */
export function partDefinitionsOf(def) {
  return panePartsOf(def).map((p) => partDefinition(def, p))
}

/** The whole definition a part was made from, or null for a definition that is not a part. */
export function wholeOfPart(def) {
  return (def && def[WHOLE]) || null
}

/**
 * ⭐⭐ (2026-12-22, challenge-X011) The drawings one part draws, of its whole run's (`runtime/runtimeObjects.js`'s payload):
 * the SAME payload for the home part when no drawing names another pane; null for a part that draws none. A drawing with
 * `props.own_pane` (`prelude.js::__ownPane`: `pane: 'own'` in a program whose home is the price chart) is the `own` part's,
 * placed there as that pane's own drawings are, by its scale; where no output made such a pane it stays at home. A fill
 * goes with its first line. What the run has to say about its drawings (`notes`) is said once, by the home part.
 */
export function partDrawings(payload, part) {
  const of = part && part.partOf
  if (!payload || !of) return payload || null
  const live = Array.isArray(payload.live) ? payload.live : []
  const named = new Set(!of.home && of.part !== 'own' ? [] : live.filter((o) => o && o.props && o.props.own_pane === true).map((o) => o.id))
  const there = named.size > 0 && homePartOf(wholeOfPart(part)) === 'price' && panePartsOf(wholeOfPart(part)).includes('own')
  if (of.home && !there) return payload
  if (!there) return null
  for (const o of live) if (o && o.family === 'linefill' && named.has(((o.props || {}).line1 || {}).__ref)) named.add(o.id)
  const { notes, ...rest } = payload
  return { ...rest, live: live.filter((o) => named.has(o && o.id) !== of.home), ...(of.home && notes ? { notes } : {}) }
}

/** The panes a stored instance hides (`presentation.hiddenPanes`). */
export function hiddenPanesOf(inst) {
  const h = inst && inst.presentation && inst.presentation.hiddenPanes
  return Array.isArray(h) ? h.filter(isPart) : []
}

const _expanded = new WeakMap()
/**
 * The chart's instances with each multi-pane instance drawn as one instance per pane, in place (its own pane first).
 * The SAME list when nothing expands. A part keeps every field of its instance (inputs, presentation, display), with
 * `defId` its part definition and `partOf: {instanceId, defId, part}`; the part in the indicator's own pane keeps the
 * instance's id and placement.
 */
export function expandPaneParts(instances, getDefinition) {
  if (!Array.isArray(instances) || typeof getDefinition !== 'function') return instances
  let out = null
  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i]
    const def = inst && typeof inst.defId === 'string' && !parsePartId(inst.defId) ? getDefinition(inst.defId) : null
    const parts = def ? panePartsOf(def) : []
    if (parts.length < 2) { if (out) out.push(inst); continue }
    if (!out) out = instances.slice(0, i)
    const hit = _expanded.get(inst)
    if (hit && hit.def === def) { out.push(...hit.list); continue }
    const hidden = hiddenPanesOf(inst)
    const list = parts.map((part, k) => {
      const v = { ...inst, defId: partDefId(def.id, part), partOf: Object.freeze({ instanceId: inst.instanceId, defId: def.id, part }) }
      if (k > 0) { v.instanceId = partInstanceId(inst.instanceId, part); delete v.placement }
      if (hidden.includes(part)) v.hidden = true
      return v
    })
    _expanded.set(inst, { def, list })
    out.push(...list)
  }
  return out || instances
}

/**
 * Own-pane keys with each multi-pane instance's further own panes placed right after it, as `expandPaneParts` lays
 * them out: the key list the pane-order writers (`paneOrder.movePane`) need so a part's place in the stack is kept.
 */
export function expandPaneKeys(keys, instances, getDefinition) {
  if (!Array.isArray(keys)) return keys
  const byId = new Map((Array.isArray(instances) ? instances : []).filter((i) => i && i.instanceId).map((i) => [i.instanceId, i]))
  const out = []
  for (const k of keys) {
    out.push(k)
    const inst = byId.get(k)
    const def = inst && typeof getDefinition === 'function' ? getDefinition(inst.defId) : null
    const parts = def ? panePartsOf(def) : []
    const hidden = hiddenPanesOf(inst)
    for (const part of parts.slice(1)) if (!onPriceChart(part) && !hidden.includes(part)) out.push(partInstanceId(k, part))
  }
  return out
}
