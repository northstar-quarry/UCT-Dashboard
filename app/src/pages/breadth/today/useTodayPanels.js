import { useCallback, useEffect, useRef, useState } from 'react'
import {
  PANEL_BY_ID, MAX_PANELS, loadPanels, savePanels, defaultPanels, isDefaultLayout, metricInUniverse,
} from './intradayPanels'
import {
  BUILTIN, loadLayouts, saveLayouts, recordPanels, panelsOf, switchLayout, saveAsLayout, renameLayout,
  duplicateLayout, deleteLayout, revertBuiltin, layoutIds, layoutLabel,
} from './todayLayouts'
import {
  MAX_RAIL_ITEMS, loadRails, saveRails, railOf, setRail, moveRail, copyRail, dropRail, toCustom, sanitizeRailItem,
} from './todayRail'
import { toggleModule, removeModule, addModule, moveModule } from './moduleStack'

let uidSeq = 0
const withUids = list => list.map(p => ({ ...p, uid: `p${++uidSeq}` }))
const stripUid = p => { const out = { ...p }; delete out.uid; return out }
const stored = ps => ps.map(stripUid)

/**
 * The member's panels — which metrics, on which universe, with which settings — persisted on this
 * device (`intradayPanels.js` PANELS_STORAGE_KEY), and the saved LAYOUTS they belong to (`todayLayouts.js`, owner
 * 2026-12-01: presets like the Market Monitor's): every change is recorded on the active layout (a draft of UCT Core,
 * or an autosave of the member's own).
 */
export default function useTodayPanels() {
  const [panels, setPanels] = useState(() => withUids(loadPanels()))
  // The layouts live in a ref (recording a change on the active layout never re-renders); `commit` stores a new
  // state and re-renders for what the menu shows (active, names).
  const [initialLayouts] = useState(loadLayouts)
  const layoutsRef = useRef(initialLayouts)
  const metaOf = s => ({ active: s.active, ids: layoutIds(s) })
  const [meta, setMeta] = useState(() => metaOf(initialLayouts))
  const commit = useCallback(next => { layoutsRef.current = next; saveLayouts(next); setMeta(metaOf(next)) }, [])
  const lastRecorded = useRef(null)
  // The rail's scoreboard setup, one per layout (todayRail.js, owner 2026-12-02).
  const [rails, setRails] = useState(loadRails)
  useEffect(() => { saveRails(rails) }, [rails])

  useEffect(() => { savePanels(stored(panels)) }, [panels])
  // Every change to the working list is recorded on the active layout (a layout switch pre-sets
  // `lastRecorded`, so loading a layout never writes it back onto itself).
  useEffect(() => {
    const list = stored(panels)
    const sig = JSON.stringify(list)
    if (lastRecorded.current === sig) return
    lastRecorded.current = sig
    layoutsRef.current = recordPanels(layoutsRef.current, list)
    saveLayouts(layoutsRef.current)
  }, [panels])

  // A new metric keeps the panel's display switches (and its universe, where the metric is
  // published there); its title and line colors belonged to the old one.
  const change = useCallback((uid, id) => setPanels(ps => ps.map(p => {
    if (p.uid !== uid) return p
    const next = { uid, id, ...(p.opts ? { opts: p.opts } : {}) }
    if (p.universe && metricInUniverse(PANEL_BY_ID[id], p.universe)) next.universe = p.universe
    return next
  })), [])
  const changeUniverse = useCallback((uid, u) => setPanels(ps => ps.map(p => (p.uid === uid ? { ...p, universe: u } : p))), [])
  const patch = useCallback((uid, fn) => setPanels(ps => ps.map(p => (p.uid === uid ? { ...fn(p), uid } : p))), [])
  const remove = useCallback(uid => setPanels(ps => (ps.length > 1 ? ps.filter(p => p.uid !== uid) : ps)), [])
  const add = useCallback(id => setPanels(ps => (ps.length < MAX_PANELS ? [...ps, ...withUids([{ id }])] : ps)), [])
  const reset = useCallback(() => setPanels(withUids(defaultPanels())), [])
  const isDefault = isDefaultLayout(stored(panels))

  // ── layouts ──
  const show = useCallback(list => {
    lastRecorded.current = JSON.stringify(list)
    setPanels(withUids(list))
  }, [])
  const switchTo = useCallback(id => {
    const s = layoutsRef.current
    if (id === s.active) return
    const next = switchLayout(s, id)
    commit(next)
    show(panelsOf(next, next.active))
  }, [commit, show])
  // Each layout action carries the layout's rail along (only when the action took).
  const saveAs = useCallback(name => {
    const s = layoutsRef.current
    const next = saveAsLayout(s, name, stored(panels))
    if (next === s) return
    commit(next)
    setRails(r => copyRail(r, s.active, next.active))
  }, [commit, panels])
  const rename = useCallback((from, to) => {
    const s = layoutsRef.current
    const next = renameLayout(s, from, to)
    if (next === s) return
    commit(next)
    setRails(r => moveRail(r, from, String(to).trim()))
  }, [commit])
  const duplicate = useCallback(id => {
    const s = layoutsRef.current
    const next = duplicateLayout(s, id)
    if (next === s) return
    commit(next)
    const made = Object.keys(next.layouts).find(n => !s.layouts[n])
    if (made) setRails(r => copyRail(r, id, made))
  }, [commit])
  const removeLayout = useCallback(id => {
    const s = layoutsRef.current
    const next = deleteLayout(s, id)
    commit(next)
    setRails(r => dropRail(r, id))
    if (s.active === id) show(panelsOf(next, BUILTIN))
  }, [commit, show])
  const revert = useCallback(() => {
    commit(revertBuiltin(layoutsRef.current))
    setRails(r => dropRail(r, BUILTIN))
    show(defaultPanels())
  }, [commit, show])

  const layoutApi = {
    active: meta.active, activeLabel: layoutLabel(meta.active), ids: meta.ids,
    isEdited: meta.active === BUILTIN && !isDefault,
    switchTo, saveAs, rename, duplicate, remove: removeLayout, revert,
  }
  // ── the rail (per active layout) ──
  const active = meta.active
  const rail = railOf(rails, active)
  const updateRail = useCallback(fn => setRails(r => setRail(r, active, fn(railOf(r, active)))), [active])
  const panelsNow = useRef(panels)
  useEffect(() => { panelsNow.current = panels }, [panels])
  const railApi = {
    ...rail,
    setMode: m => updateRail(r => (m === 'custom' ? toCustom(r, stored(panelsNow.current)) : { ...r, mode: 'linked' })),
    setSort: sort => updateRail(r => ({ ...r, sort })),
    addItem: id => updateRail(r => (r.items.length < MAX_RAIL_ITEMS ? { ...r, items: [...r.items, { id }] } : r)),
    removeRow: i => updateRail(r => ({ ...r, items: r.items.filter((_, j) => j !== i) })),
    setItemUniverse: (i, universe) => updateRail(r => ({
      ...r, items: r.items.map((it, j) => (j === i ? sanitizeRailItem({ id: it.id, universe }) ?? it : it)),
    })),
    canAdd: rail.items.length < MAX_RAIL_ITEMS,
    // the module stack (owner 2026-12-02)
    toggleModule: id => updateRail(r => ({ ...r, modules: toggleModule(r.modules, id) })),
    removeModule: id => updateRail(r => ({ ...r, modules: removeModule(r.modules, id) })),
    addModule: id => updateRail(r => ({ ...r, modules: addModule(r.modules, id) })),
    moveModule: (id, by) => updateRail(r => ({ ...r, modules: moveModule(r.modules, id, by) })),
  }
  // "Chart this": a rail row's measure (and universe) replaces a chart, or becomes a new one.
  const chartThis = useCallback((uid, item) => {
    if (uid == null) {
      setPanels(ps => (ps.length < MAX_PANELS ? [...ps, ...withUids([item.universe ? { id: item.id, universe: item.universe } : { id: item.id }])] : ps))
      return
    }
    setPanels(ps => ps.map(p => {
      if (p.uid !== uid) return p
      const next = { uid, id: item.id, ...(p.opts ? { opts: p.opts } : {}) }
      if (item.universe && metricInUniverse(PANEL_BY_ID[item.id], item.universe)) next.universe = item.universe
      return next
    }))
  }, [])

  return { panels, change, changeUniverse, patch, remove, add, reset, isDefault, layouts: layoutApi, rail: railApi, chartThis }
}
