// app/src/pages/charts/grid/useMultiChartState.js
//
// Owns the Multi-Chart grid mode's working state — {mode, layout, cells,
// syncCrosshair} — persisted to the `multichart_state` pref with the exact
// hydration discipline ChartsWorkspace uses for its own layout: never persist
// before server prefs settle (the V1 hydration-clobber race), 500ms debounced
// saves on discrete changes only, flush-on-unmount. Hoisted into a hook so
// ChartsWorkspace's header (the Multi Charts dropdown) and the grid body share
// one source of truth without bloating the workspace file.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import usePreferences from '../../../hooks/usePreferences'
// (2026-12-02) a keyed reader (hooks/usePreferences `keys`): this renders again only when one of these changes, not on
// every save of any preference (the board saves its layout and linked tickers while the member works)
const PREF_KEYS = ['multichart_state']
import { beginPrefsOp } from '../../../lib/prefsSession'
import {
  sanitizeState, sanitizeCellSettings, makeDefaultState, parseLayoutId, reconcileCells, makeLayout,
  sanitizePage, DECKS_MAX, DECK_STEPS_MAX, AUTO_ADVANCE,
} from './gridLayouts'
import { readScopedField, writeScopedField } from '../presentation/devicePresentation'
import { readLastMode, writeLastMode } from './lastMode'

// A cell's own chart settings (policy A), carried only when present and valid —
// an absent key keeps an unforked cell byte-identical to its pre-feature shape.
function withSettings(c) {
  return sanitizeCellSettings(c?.settings) ? { settings: c.settings } : {}
}

function parseRaw(raw) {
  if (!raw) return null
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!parsed || typeof parsed !== 'object') return null
    return { mode: parsed.mode === 'grid' ? 'grid' : 'workspace', ...sanitizeState(parsed) }
  } catch { return null }
}

/** The grid as this page reads it from its stored copy (none, or not readable: the default one). */
export const readGrid = (raw) => parseRaw(raw) || { mode: 'workspace', ...makeDefaultState() }

/**
 * @param deviceClass MOB-08 — 'desktop' | 'mobile', from `deviceClassOf(isMobile)`
 *   in ChartsWorkspace. Defaults to 'desktop' so every existing caller and test
 *   keeps its exact pre-MOB-08 behaviour.
 *
 * ⛔ TWO SHAPES, DELIBERATELY. `persisted` is what goes to the server: legacy
 * `mode` (the desktop's compatibility mirror) plus `presentation[class].mode`.
 * `state` is what the UI reads: the same object with `mode` RESOLVED for THIS
 * device. Collapsing them is the bug — persisting the resolved value is exactly
 * how a phone would write its answer into the desktop's field.
 */
export default function useMultiChartState(deviceClass = 'desktop', userId = null) {
  const { prefs, setPref, loading: prefsLoading } = usePreferences(true, { keys: PREF_KEYS })
  const [persisted, setState] = useState(() => readGrid(prefs?.multichart_state))
  // The ref feeds `scheduleSave`, so it MUST hold the persisted shape.
  const stateRef = useRef(persisted)
  stateRef.current = persisted

  // ⛔ THE VIEW ON SCREEN (owner 2026-12-29: "always open where I left it, and never change by itself"). Decided once per
  // member and shell, before the paint: the view last switched to here (lastMode.js), else the server copy IF it is
  // already in hand, else Workspace. From then on ONLY `rememberMode` moves it, and only a deliberate switch calls that:
  // never the server's late answer, never a change to the cells (a hidden grid's own page fill used to open the grid).
  const viewKey = `${userId ?? ''}|${deviceClass}`
  const openView = () => ({ key: viewKey, mode: readLastMode(deviceClass, userId) || readScopedField(persisted, deviceClass, 'mode') })
  const [view, setView] = useState(openView)
  let shown = view
  if (view.key !== viewKey) { shown = openView(); setView(shown) }   // the member became known, or the shell changed
  const mode = shown.mode
  const state = useMemo(() => ({ ...persisted, mode }), [persisted, mode])

  // The grid's ONE shared ChartSettingsModal — opened from the Multi Charts
  // dropdown or any cell's right-click menu; rendered by MultiChartGrid.
  const [settingsOpen, setSettingsOpen] = useState(false)
  // The ONE maximized cell (its id), or null. Never persisted: a maximize is a view of this tab. Lifted here from
  // MultiChartGrid so its maximize button and the UCT Agent (useGridAgentControl) share one writer.
  const [maxId, setMaxId] = useState(null)

  // Pick up prefs that arrive after initial render (async fetch), once.
  const loadedRef = useRef(false)
  useEffect(() => {
    if (loadedRef.current) return
    const parsed = parseRaw(prefs?.multichart_state)
    if (parsed) { setState(parsed); loadedRef.current = true }
  }, [prefs?.multichart_state])

  // Hydration gate — mirrors ChartsWorkspace's hydratedRef pattern.
  const hydratedRef = useRef(false)
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => {
    if (!prefsLoading) { hydratedRef.current = true; setHydrated(true) }
  }, [prefsLoading])

  // ⛔ A pending save carries the member it was made for (`beginPrefsOp`, captured when it is
  // scheduled). The Charts board remounts on a change of member (ChartsWorkspace keys it by the
  // session generation), so this hook unmounts exactly at the switch: an unguarded flush wrote A's
  // grid into B's account. A stale save is dropped; the same member's save still lands.
  const saveTimerRef = useRef(null)
  const saveOpRef = useRef(null)
  const scheduleSave = useCallback(() => {
    if (!hydratedRef.current) return
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    const op = beginPrefsOp()
    saveOpRef.current = op
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null
      if (op.stale()) return
      setPref('multichart_state', JSON.stringify(stateRef.current))
    }, 500)
  }, [setPref])

  // Flush a pending save on SPA nav / unmount so the last change always sticks.
  useEffect(() => {
    return () => {
      if (saveTimerRef.current && hydratedRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
        if (saveOpRef.current?.stale()) return
        setPref('multichart_state', JSON.stringify(stateRef.current))
      }
    }
  }, [setPref])

  // ⭐ UCT Agent: write the board NOW and say whether the server took it. A receipt never claims a change was saved on the
  // strength of the debounce above. Same member guard and same writer as the debounced save.
  const flushSave = useCallback(async () => {
    await Promise.resolve()   // apply() schedules on a microtask; let it land first
    if (!hydratedRef.current) return { ok: false, reason: 'not-saved' }
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null }
    const op = beginPrefsOp()
    saveOpRef.current = op
    if (op.stale()) return { ok: false, reason: 'not-saved' }
    try {
      const ok = await setPref('multichart_state', JSON.stringify(stateRef.current))
      return ok === false ? { ok: false, reason: 'not-saved' } : { ok: true }
    } catch { return { ok: false, reason: 'not-saved' } }
  }, [setPref])

  // The ONE way the view moves: a switch the member (or the UCT Agent for them) made in this window.
  const rememberMode = useCallback((next) => {
    writeLastMode(deviceClass, userId, next)
    setView({ key: `${userId ?? ''}|${deviceClass}`, mode: next })
  }, [deviceClass, userId])
  // A device that never switched keeps the view it opened on, so a later save from another window cannot decide the next open.
  useEffect(() => {
    if (hydrated && userId != null && !readLastMode(deviceClass, userId)) writeLastMode(deviceClass, userId, mode)
  }, [hydrated, userId, deviceClass, mode])

  const apply = useCallback((updater) => {
    setState(prev => {
      const next = updater(prev)
      // scheduleSave reads stateRef, which this render pass updates — schedule
      // on the next microtask so the ref already holds `next` when it fires.
      queueMicrotask(scheduleSave)
      return next
    })
  }, [scheduleSave])

  const enterGrid = useCallback((layoutId) => {
    rememberMode('grid')
    apply(prev => {
      const layout = parseLayoutId(layoutId || prev.layout)
      return writeScopedField({ ...prev, layout: layout.id, cells: reconcileCells(prev.cells, layout.cellCount) }, deviceClass, 'mode', 'grid')
    })
  }, [apply, deviceClass, rememberMode])

  const exitGrid = useCallback(() => {
    rememberMode('workspace')
    apply(prev => writeScopedField(prev, deviceClass, 'mode', 'workspace'))
  }, [apply, deviceClass, rememberMode])

  const applyCustomLayout = useCallback((rows, cols) => {
    rememberMode('grid')
    apply(prev => {
      const layout = makeLayout(rows, cols)
      return writeScopedField({ ...prev, layout: layout.id, cells: reconcileCells(prev.cells, layout.cellCount) }, deviceClass, 'mode', 'grid')
    })
  }, [apply, deviceClass, rememberMode])

  // Per-cell updates preserve the identity of every untouched cell so the
  // React.memo'd GridChartCells only re-render the edited one.
  // Interval sync (option E, owner 12-21): a NEW timeframe on one cell is written to every cell in the same apply.
  const updateCellAt = useCallback((index, nextCell) => {
    apply(prev => {
      const tfChanged = prev.syncInterval && nextCell?.tf && nextCell.tf !== prev.cells[index]?.tf
      if (tfChanged) return { ...prev, cells: prev.cells.map((c, i) => (i === index ? nextCell : (c.tf === nextCell.tf ? c : { ...c, tf: nextCell.tf }))) }
      return { ...prev, cells: prev.cells.map((c, i) => (i === index ? nextCell : c)) }
    })
  }, [apply])

  // Bulk fill (Groups mode). ONE apply() — never a loop of updateCellAt (that
  // races the debounced save). Reuse a cell id when the target sym matches an
  // existing cell's sym so overlapping charts don't remount; mint fresh ids
  // only for genuinely-new syms. Fills the current grid size (layout.cellCount).
  const fillCells = useCallback((syms, group = null) => {
    apply(prev => {
      const want = (Array.isArray(syms) ? syms : [])
        .map(s => (typeof s === 'string' ? s.trim().toUpperCase() : null))
        .filter(Boolean)
      const layout = parseLayoutId(prev.layout)
      // Always fill the CURRENT grid size: under-fill -> trailing empty cells
      // (spec under-fill contract), over-fill -> extra syms dropped. Keeps
      // cells.length === cellCount like every other mutator.
      const count = layout.cellCount
      // Pool of reusable prior CELLS by sym (each used once), so a matched sym
      // keeps its id (no remount) AND its own tf + chart Style override.
      const pool = new Map()
      for (const c of prev.cells) {
        if (c.sym && !pool.has(c.sym)) pool.set(c.sym, c)
      }
      const used = new Set()
      const cells = []
      for (let i = 0; i < count; i++) {
        const sym = want[i] || null
        const match = sym ? pool.get(sym) : null
        if (match && !used.has(match.id)) {
          used.add(match.id)
          cells.push({ id: match.id, sym, tf: match.tf || 'D', chartType: match.chartType || null, ...withSettings(match) })
        } else {
          // Positional tf/style retention (mega-review #13): a NEW sym landing
          // in slot i inherits slot i's previous timeframe + chart style — a
          // board set to 65m/hollow stays 65m/hollow across group refills
          // instead of snapping every cell back to Daily. The slot's own chart
          // settings (a forked cell, policy A) ride the same rule: the setup the
          // member built in that slot stays in that slot.
          const at = prev.cells[i]
          cells.push({
            id: Math.random().toString(36).slice(2, 8), sym,
            tf: at?.tf || 'D', chartType: at?.chartType || null, ...withSettings(at),
          })
        }
      }
      // A group fill (Peer fill) takes the grid over from paging (owner 2026-12-23: the two never fight over the cells).
      const paging = group ? { page: null, deck: null } : {}
      return { ...prev, cells, group: group || prev.group || null, ...paging }   // ⛔ never the view: a fill can land after the member left
    })
  }, [apply])

  // ── Paging (owner 2026-12-23): flip the grid through any list ──
  // ONE apply per page turn: the pinned positions keep their cell (id, ticker, look); every other position takes the
  // page's next symbol, reusing a cell whose ticker matches (no remount) and otherwise inheriting the slot's timeframe and
  // chart style, exactly as fillCells does. `layout` (a deck step) resizes the grid in the same write.
  const fillPage = useCallback((syms, { at = 0, layout = null, page = null } = {}) => {
    apply(prev => {
      const lay = parseLayoutId(layout || prev.layout)
      const base = reconcileCells(prev.cells, lay.cellCount)
      const nextPage = sanitizePage({ ...(prev.page || {}), ...(page || {}), at }, lay.cellCount)
      if (!nextPage) return prev
      const pins = new Set(nextPage.pins)
      const want = (Array.isArray(syms) ? syms : []).map(x => (typeof x === 'string' ? x.trim().toUpperCase() : null)).filter(Boolean)
      const pool = new Map()
      base.forEach((c, i) => { if (!pins.has(i) && c.sym && !pool.has(c.sym)) pool.set(c.sym, c) })
      const used = new Set()
      let k = 0
      const cells = base.map((at0, i) => {
        if (pins.has(i)) return at0
        const sym = want[k++] || null
        const match = sym ? pool.get(sym) : null
        if (match && !used.has(match.id)) { used.add(match.id); return { ...match, sym } }
        return { id: Math.random().toString(36).slice(2, 8), sym, tf: at0?.tf || 'D', chartType: at0?.chartType || null, ...withSettings(at0) }
      })
      return { ...prev, layout: lay.id, cells, page: nextPage, groupsMode: false, group: null }   // ⛔ never the view: the hidden grid runs this too
    })
  }, [apply])

  /** Start flipping through `src` (a new list starts at its first page; a deck run keeps going). */
  const startPaging = useCallback((src, { sort = null, keepDeck = false } = {}) => {
    apply(prev => {
      const page = sanitizePage({ src, at: 0, sort: sort || prev.page?.sort || 'list', pins: prev.page?.pins || [], map: prev.page?.map }, parseLayoutId(prev.layout).cellCount)
      return { ...prev, page, groupsMode: false, group: null, ...(keepDeck ? {} : { deck: null }) }
    })
  }, [apply])

  const setPageField = useCallback((patch) => {
    apply(prev => (prev.page ? { ...prev, page: sanitizePage({ ...prev.page, ...patch }, parseLayoutId(prev.layout).cellCount) } : prev))
  }, [apply])

  const stopPaging = useCallback(() => {
    apply(prev => ({ ...prev, page: null, deck: null }))
  }, [apply])

  const togglePin = useCallback((index) => {
    apply(prev => {
      if (!prev.page) return prev
      const pins = prev.page.pins.includes(index) ? prev.page.pins.filter(i => i !== index) : [...prev.page.pins, index]
      return { ...prev, page: sanitizePage({ ...prev.page, pins }, parseLayoutId(prev.layout).cellCount) }
    })
  }, [apply])

  // ── Decks: a saved routine of pages, each with its own list, grid size and sort ──
  const stepOf = (prev) => (prev.page ? { src: prev.page.src, layout: prev.layout, sort: prev.page.sort } : null)
  const saveDeck = useCallback((name) => {
    const id = Math.random().toString(36).slice(2, 10)
    apply(prev => {
      const step = stepOf(prev)
      if (!step || (prev.decks || []).length >= DECKS_MAX) return prev
      const decks = [...(prev.decks || []), { id, name: (name || '').trim().slice(0, 60) || 'My deck', steps: [step] }]
      return { ...prev, decks, deck: { id, step: 0, auto: 0 } }
    })
    return id
  }, [apply])

  const editDeck = useCallback((id, fn) => {
    apply(prev => {
      const decks = (prev.decks || []).map(d => (d.id === id ? fn(d, prev) : d)).filter(d => d && d.steps.length)
      const run = prev.deck && decks.find(d => d.id === prev.deck.id)
        ? { ...prev.deck, step: Math.min(prev.deck.step, decks.find(d => d.id === prev.deck.id).steps.length - 1) } : null
      return { ...prev, decks, deck: run }
    })
  }, [apply])

  // Adding the list on screen makes it the step the deck is on, so the deck carries on from there.
  const addDeckStep = useCallback((id) => {
    editDeck(id, (d, prev) => {
      const step = stepOf(prev)
      return step && d.steps.length < DECK_STEPS_MAX ? { ...d, steps: [...d.steps, step] } : d
    })
    apply(prev => {
      const d = (prev.decks || []).find(x => x.id === id)
      return d && prev.deck?.id === id ? { ...prev, deck: { ...prev.deck, step: d.steps.length - 1 } } : prev
    })
  }, [editDeck, apply])
  const removeDeckStep = useCallback((id, i) => editDeck(id, d => ({ ...d, steps: d.steps.filter((_, j) => j !== i) })), [editDeck])
  const moveDeckStep = useCallback((id, i, dir) => editDeck(id, d => {
    const j = i + dir
    if (j < 0 || j >= d.steps.length) return d
    const steps = [...d.steps];[steps[i], steps[j]] = [steps[j], steps[i]]
    return { ...d, steps }
  }), [editDeck])
  const renameDeck = useCallback((id, name) => editDeck(id, d => ({ ...d, name: (name || '').trim().slice(0, 60) || d.name })), [editDeck])
  const deleteDeck = useCallback((id) => editDeck(id, () => null), [editDeck])

  /** Run a deck from `step` (its list, grid size and sort). The grid fills when the pager has resolved the list. */
  const runDeck = useCallback((id, step = 0) => {
    rememberMode('grid')
    apply(prev => {
      const d = (prev.decks || []).find(x => x.id === id)
      if (!d) return prev
      const i = Math.max(0, Math.min(d.steps.length - 1, step))
      const st = d.steps[i]
      const lay = parseLayoutId(st.layout)
      const page = sanitizePage({ src: st.src, at: 0, sort: st.sort, pins: [], map: prev.page?.map }, lay.cellCount)
      return writeScopedField({
        ...prev, layout: lay.id, cells: reconcileCells(prev.cells, lay.cellCount), page,
        groupsMode: false, group: null, deck: { id, step: i, auto: prev.deck?.id === id ? prev.deck.auto : 0 },
      }, deviceClass, 'mode', 'grid')
    })
  }, [apply, deviceClass, rememberMode])

  const setDeckAuto = useCallback((sec) => {
    apply(prev => (prev.deck ? { ...prev, deck: { ...prev.deck, auto: AUTO_ADVANCE.includes(sec) ? sec : 0 } } : prev))
  }, [apply])

  // Verbatim board restore (Undo): unlike fillCells (which rebuilds cells from
  // bare syms — discarding per-cell tf + chart style), this reapplies the exact
  // snapshot cells, preserving id/sym/tf/chartType AND empty positions, and
  // sets the group verbatim (null clears it — no falsy-coalesce like fillCells).
  const restoreCells = useCallback((cellsIn, group = null) => {
    apply(prev => {
      const layout = parseLayoutId(prev.layout)
      const restored = (Array.isArray(cellsIn) ? cellsIn : []).map(c => ({
        id: typeof c?.id === 'string' && c.id ? c.id : Math.random().toString(36).slice(2, 8),
        sym: c?.sym || null,
        tf: c?.tf || 'D',
        chartType: c?.chartType || null,
        ...withSettings(c),
      }))
      return { ...prev, cells: reconcileCells(restored, layout.cellCount), group: group || null }
    })
  }, [apply])

  // ⭐ UCT Agent Undo: the board EXACTLY as persisted (device scoping included), and a verbatim restore of it. Only ever
  // handed a string this hook produced; anything unreadable is ignored.
  // The view is this window's own, so it is written into the snapshot (the stored copy may name another window's).
  const viewRef = useRef(mode)
  viewRef.current = mode
  const snapshot = useCallback(() => {
    const cur = stateRef.current, v = viewRef.current
    return JSON.stringify(readScopedField(cur, deviceClass, 'mode') === v ? cur : writeScopedField(cur, deviceClass, 'mode', v))
  }, [deviceClass])
  const restoreSnapshot = useCallback((raw) => {
    let next = null
    try { next = JSON.parse(raw) } catch { next = null }
    if (!next || typeof next !== 'object') return false
    rememberMode(readScopedField(next, deviceClass, 'mode'))
    apply(() => next)
    return true
  }, [apply, deviceClass, rememberMode])

  const setGroup = useCallback((group) => {
    apply(prev => ({ ...prev, group: group || null }))
  }, [apply])

  const clearGroup = useCallback(() => {
    apply(prev => ({ ...prev, group: null }))
  }, [apply])

  const setSyncCrosshair = useCallback((on) => {
    apply(prev => ({ ...prev, syncCrosshair: !!on }))
  }, [apply])

  const setSyncTimeRange = useCallback((on) => {
    apply(prev => ({ ...prev, syncTimeRange: !!on }))
  }, [apply])

  // Turning interval sync ON lines every chart up on the first chart's timeframe at once.
  const setSyncInterval = useCallback((on) => {
    apply(prev => {
      if (!on) return { ...prev, syncInterval: false }
      const tf = prev.cells[0]?.tf
      return { ...prev, syncInterval: true, cells: tf ? prev.cells.map(c => (c.tf === tf ? c : { ...c, tf })) : prev.cells }
    })
  }, [apply])

  // Owner 2026-12-23: chart-settings sync. Turning it back ON adopts the worked chart's look for all (MultiChartGrid).
  const setSyncSettings = useCallback((on) => {
    apply(prev => ({ ...prev, syncSettings: !!on }))
  }, [apply])

  const setGroupsMode = useCallback((on) => {
    // The toggle IS the scanning gate. Turning it OFF also clears the loaded
    // group so the heat header + badges drop and the grid becomes plain manual
    // (the charts themselves stay — you keep what you were looking at).
    // Peer fill ON takes the grid from paging (owner 2026-12-23): typing a ticker fills peers, not the next page.
    apply(prev => ({ ...prev, groupsMode: !!on, ...(!on ? { group: null } : { page: null, deck: null }) }))
  }, [apply])

  // Apply a saved multichart template ({kind:'multichart', layout, cells}).
  const applyGridTemplate = useCallback((tpl) => {
    const l = tpl?.layout
    if (!l || l.kind !== 'multichart') return
    rememberMode('grid')
    apply(prev => {
      // A grid saved with its setup (option E) brings its sync choices back; an older save keeps the member's current ones.
      const pick = (k) => (typeof l[k] === 'boolean' ? l[k] : prev[k])
      const s = sanitizeState({ layout: l.layout, cells: l.cells, syncCrosshair: pick('syncCrosshair'), syncTimeRange: pick('syncTimeRange'), syncInterval: pick('syncInterval'), syncSettings: pick('syncSettings'), group: l.group })
      // A saved Group board comes back in scanning mode; a plain saved grid does not.
      // ⛔ `...prev` first: a template replaces the BOARD, never the device
      // scoping. Rebuilding from `{mode, ...s}` dropped `presentation`, which
      // would silently clear every other device's branch on apply.
      // A saved grid that pages opens on its list's first page; one that does not stops paging.
      const page = l.page?.src ? sanitizePage({ ...l.page, at: 0 }, parseLayoutId(s.layout).cellCount) : null
      return writeScopedField({ ...prev, ...s, decks: prev.decks || [], page, deck: null, groupsMode: typeof l.groupsMode === 'boolean' ? (l.groupsMode || !!s.group) : !!s.group }, deviceClass, 'mode', 'grid')
    })
  }, [apply, deviceClass, rememberMode])

  return {
    state, hydrated,
    settingsOpen, setSettingsOpen, maxId, setMaxId,
    enterGrid, exitGrid, applyCustomLayout, updateCellAt, setSyncCrosshair, setSyncTimeRange, setSyncInterval, setSyncSettings, setGroupsMode, applyGridTemplate,
    fillCells, restoreCells, setGroup, clearGroup, flushSave, snapshot, restoreSnapshot,
    fillPage, startPaging, setPageField, stopPaging, togglePin,
    saveDeck, addDeckStep, removeDeckStep, moveDeckStep, renameDeck, deleteDeck, runDeck, setDeckAuto,
  }
}
