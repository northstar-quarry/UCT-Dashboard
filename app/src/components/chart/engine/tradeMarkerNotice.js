// app/src/components/chart/engine/tradeMarkerNotice.js
//
// ─── the outcome a member surface reads (the disclosure strip, `pane/AttachedPineDisclosures.jsx`) ───────────────────────────
//
// ⭐ SCOPED BY BINDER, THEN BY INSTANCE (as `objectRenderNotice.js`): one instance id can be drawn
// by several binders at once (a grid cell, a workspace widget, a popup), so an instance-only key
// let chart A's sync or teardown overwrite or erase chart B's outcome. An absent scope is `''`.
// ⭐ EMITS ONLY ON A CHANGE BY VALUE: `tradeMarkersOf` builds a fresh object every sync, so an
// identity check would re-render a listener on every sync with nothing changed.

/** scope → instanceId → `{ result, key }` */
const published = new Map()
const listeners = new Set()
const valueKey = (r) => JSON.stringify(r)
const emit = (instanceId, scope) => {
  for (const fn of [...listeners]) { try { fn(instanceId, scope) } catch { /* a listener never breaks the chart */ } }
}

/** Record (or clear, with null) one instance's marker outcome in one binder's scope. */
export function publishTradeMarkers(instanceId, result, scope = '') {
  if (!instanceId) return
  const sc = scope || ''
  const own = published.get(sc)
  const had = own ? own.get(instanceId) : undefined
  if (!result) {
    if (!had) return
    own.delete(instanceId)
    if (!own.size) published.delete(sc)
    emit(instanceId, sc)
    return
  }
  const key = valueKey(result)
  if (had && had.key === key) return
  if (own) own.set(instanceId, { result, key })
  else published.set(sc, new Map([[instanceId, { result, key }]]))
  emit(instanceId, sc)
}
/** One instance's outcome in one binder's scope, or null. */
export function tradeMarkersFor(instanceId, scope = '') {
  const own = published.get(scope || '')
  const hit = own ? own.get(instanceId) : undefined
  return hit ? hit.result : null
}
/** ⭐ Subscribe; returns the unsubscribe. */
export function onTradeMarkersChange(fn) { listeners.add(fn); return () => listeners.delete(fn) }
/** ⛔ TEST SEAM. */
export function resetTradeMarkers() { published.clear(); listeners.clear() }

/** ⭐⭐ (2026-12-22) WHY THIS STRATEGY'S CHART HAS NO TRADE MARKERS, OR FEWER THAN ITS ORDERS: the outcome's own sentence, or null
 *  when every marker is drawn (or none was asked for). ⚰️ The sentences existed and no member surface read them: a strategy whose
 *  half and rest were stopped out together had no arrows at all, and nothing said why. */
export function tradeMarkerNoteFor(instanceId, scope = '') {
  const r = tradeMarkersFor(instanceId, scope)
  return r && typeof r.sentence === 'string' && r.sentence ? r.sentence : null
}
