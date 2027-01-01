// The Journal workspace's boards for one page (boardModel.js holds the rules). Read once from the
// member's preferences when they have answered, kept in React state, and written back 500 ms after
// the last change (a drag fires many). Nothing is written before the preferences were read, and
// nothing at all when the read failed: boards drawn from defaults must never replace stored ones.
// The Screener scan board's hook (screener/focus/board/useScanBoard.js) is the pattern.
import { lookOf } from './workspaceSettings'
import { sessionNow } from './sessionNow'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import usePreferences from '../../../hooks/usePreferences'
import * as model from './boardModel'
// Imported by name so the server's preference-key rail can read which keys this file writes
// (tests/test_preference_key_validation.py).
import { BOARDS_PREF, BOARDS_PREF_TABLET } from './boardModel'
import { PRESETS } from './presets'
import { TYPES, RETIRED } from './widgetRegistry'
import { CLEARED } from './filters'
import { boardFor } from './sections'
import { askedFilter } from '../lib/filterAddress'

const SAVE_MS = 500
export const UNDO_DEPTH = 30
const CTX = { presets: PRESETS, types: TYPES, retired: RETIRED }
const seed = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`

// The boards on screen now. A trade's, a position's or a day's own page draws the bar anew (App.jsx), and so does the way back from it: the
// bar that comes takes the boards over as they are. (Until 2026-12-30 it read what was stored, which is behind by SAVE_MS: "Today" pressed on
// a trade's page opened the board that had been open before, and a board made there was lost.)
let onScreen = null

// The filter an address carries, as the board's own: one change, and what the address leaves out is cleared (lib/filterAddress.js). Null when
// it carries none.
function withFilter(state, at) {
  const asked = askedFilter(at?.search, state.settings, at?.feelings)
  return asked && model.setSettings(state, asked)
}
// The board a page's address asks for (sections.js), or the state as it was when no board stands for that page: a page keeps its filter in
// its address. (Until 2026-12-31 a board did not read the filter there: "View 8 VCP trades" on Insights opened every trade.)
function atAddress(state, at) {
  const found = at?.section ? boardFor(state, at.section, at.search) : null
  if (at?.page || (at?.section && !found)) return state
  const there = found ? model.openAt(state, found.board.id, found.widget?.id) : state
  return withFilter(there, at) || there
}
// Where the Journal opens, applied once, to the boards as they are first read. A page's own address wins. Then the
// Journal settings: the first board, or the board for the part of the trading day it is now (when one is set for it).
// Anything else opens on the board the member was last on, which is what is stored.
function opened(read, at) {
  const state = model.tidied(model.withSections(read, PRESETS, TYPES), PRESETS, TYPES)
  if (at?.section && boardFor(state, at.section, at.search)) return atAddress(state, at)
  const openOn = lookOf(state.settings).openOn
  const want = openOn === 'first' ? state.boards[0] : openOn === 'session' ? model.sessionBoard(state, sessionNow()) : null
  return atAddress(want && state.boardId !== want.id ? { ...state, boardId: want.id } : state, at)
}

// `at`: what the page's address asks for, `{ section?, page?, search }`, and `feelings`, the account's own list of them (null until it is known).
export default function useJournalBoards(enabled, tier = null, at = null) {
  const { prefs, setPref, loading, readFailed } = usePreferences()
  const tablet = tier === 'tablet'
  const stored = tablet ? prefs?.[BOARDS_PREF_TABLET] : prefs?.[BOARDS_PREF]
  const [ready] = useState(() => !!enabled && !loading && !readFailed)
  const [first] = useState(() => {
    const was = ready && onScreen?.read.current && onScreen.tablet === tablet ? onScreen : null
    return was ? { state: atAddress(was.boards.current, at), steps: was.steps.current } : { state: opened(model.sanitize(ready ? stored : null, CTX), at), steps: [] }
  })
  const [state, setState] = useState(first.state)
  const [read, setRead] = useState(ready)       // these are the member's own boards, not the ones that stand in for them
  // Customize is where the member is right now, not part of a board: it is never stored.
  const [edit, setEdit] = useState(false)
  const [undoCount, setUndoCount] = useState(first.steps.length)
  const stateRef = useRef(state)
  const undoRef = useRef(first.steps)
  const hydrated = useRef(ready)
  const timer = useRef(null)
  const dirty = useRef(false)
  const writeRef = useRef(null)
  const atRef = useRef(at)
  useEffect(() => { atRef.current = at })
  useLayoutEffect(() => {
    const mine = { tablet, boards: stateRef, steps: undoRef, read: hydrated }      // stand-in boards are nobody's to take over
    onScreen = mine
    return () => { if (onScreen === mine) onScreen = null }
  }, [tablet])
  useEffect(() => {
    writeRef.current = () => {
      // `hydrated` is never set when the read failed, so this one guard covers both.
      if (!dirty.current || !hydrated.current) return
      dirty.current = false
      // Two calls with the key written out, so the server's preference-key rail can read both.
      if (tablet) setPref(BOARDS_PREF_TABLET, model.serialize(stateRef.current, CTX))
      else setPref(BOARDS_PREF, model.serialize(stateRef.current, CTX))
    }
  })
  useEffect(() => {
    if (!enabled || hydrated.current || loading || readFailed) return
    hydrated.current = true
    // Once per mount, when an external store (the preferences) answers.
    /* eslint-disable react-hooks/set-state-in-effect */
    setRead(true)
    if (stored == null) {
      // A member with nothing stored: whatever they changed while the answer was on its way is theirs to keep.
      if (dirty.current) { clearTimeout(timer.current); timer.current = setTimeout(() => writeRef.current?.(), SAVE_MS) }
      return
    }
    // Stored boards ALWAYS win over anything done to the stand-in boards before they arrived:
    // a change to the defaults must never be written over a member's own boards.
    dirty.current = false
    clearTimeout(timer.current)
    undoRef.current = []
    const next = opened(model.sanitize(stored, CTX), atRef.current)
    stateRef.current = next
    setUndoCount(0)
    setState(next)
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [enabled, loading, readFailed, stored])
  useEffect(() => () => { clearTimeout(timer.current); writeRef.current?.() }, [])

  const commit = useCallback((next) => {
    stateRef.current = next
    setState(next)
    dirty.current = true
    clearTimeout(timer.current)
    timer.current = setTimeout(() => writeRef.current?.(), SAVE_MS)
  }, [])
  // `remember: false` is for a change Undo should not walk back through (which board is open, its dates and filter, the look). So a step keeps
  // the boards from before it and no settings but `tidy`, when it changed that too (boardModel.takeStarters).
  const apply = useCallback((fn, args, remember = true) => {
    const prev = stateRef.current
    const next = fn(prev, ...args)
    if (next === prev) return false
    if (remember) {
      const { boards, boardId, settings: { tidy } } = prev
      undoRef.current = [...undoRef.current.slice(-(UNDO_DEPTH - 1)), { boards, boardId, tidy: next.settings.tidy === tidy ? undefined : tidy }]
      setUndoCount(undoRef.current.length)
    }
    commit(next)
    return true
  }, [commit])
  const undo = useCallback(() => {
    const prev = undoRef.current.pop()
    if (!prev) return false
    setUndoCount(undoRef.current.length)
    // The board the member is looking at stays open when it still exists, and the settings stay as they are now. (Until 2026-12-31 an Undo also
    // took back the dates, the filter and the look chosen since that step.)
    const { boardId: open, settings } = stateRef.current
    commit({ boards: prev.boards, boardId: prev.boards.some(b => b.id === open) ? open : prev.boardId, settings: prev.tidy === undefined ? settings : { ...settings, tidy: prev.tidy } })
    return true
  }, [commit])

  const api = useMemo(() => ({
    // The boards as they are this instant (an event may have changed them since the last render).
    peek: () => stateRef.current,
    openAddress: want => apply(atAddress, [want], false),
    // Kept like a filter chosen on the bar, also when the boards began with it.
    takeFilter: (want) => { const next = withFilter(stateRef.current, want); if (next) commit(next) },
    pickBoard: id => apply(model.pickBoard, [id], false),
    // The new widget's id (so the page can show it), or false when the board is full.
    addWidget: (type, extra) => {
      const had = new Set(model.currentBoard(stateRef.current).widgets.map(w => w.id))
      if (!apply(model.addWidget, [type, seed(), TYPES, extra])) return false
      return model.currentBoard(stateRef.current).widgets.find(w => !had.has(w.id))?.id || true
    },
    removeWidget: id => apply(model.removeWidget, [id, TYPES]),
    duplicateWidget: id => apply(model.duplicateWidget, [id, seed(), TYPES]),
    setWidget: (id, patch) => apply(model.setWidget, [id, patch, TYPES]),
    acceptLayout: proposed => apply(model.acceptLayout, [proposed, TYPES]),
    nudgeWidget: (id, dir, resize) => apply(model.nudgeWidget, [id, dir, resize, TYPES]),
    // Tabs in one slot, and widgets floating over the board (boardModel.js, "off the grid"). Opening a tab is not
    // an edit to undo, as opening a board is not.
    dockWidget: (id, hostId) => apply(model.dockWidget, [id, hostId, TYPES]),
    undockWidget: id => apply(model.undockWidget, [id, TYPES]),
    pickTab: (hostId, tabId) => apply(model.pickTab, [hostId, tabId], false),
    floatWidget: (id, box) => apply(model.floatWidget, [id, box, TYPES]),
    moveFloat: (id, box) => apply(model.moveFloat, [id, box]),
    dropFloat: id => apply(model.dropFloat, [id, TYPES]),
    addBoard: name => apply(model.addBoard, [name, seed()]),
    addPresetBoard: preset => apply(model.addPresetBoard, [preset, seed(), TYPES]),
    duplicateBoard: id => apply(model.duplicateBoard, [id, seed()]),
    renameBoard: (id, name) => apply(model.renameBoard, [id, name]),
    setBoardSession: (id, session) => apply(model.setBoardSession, [id, session]),
    deleteBoard: id => apply(model.deleteBoard, [id]),
    moveBoard: (id, to) => apply(model.moveBoard, [id, to]),
    resetBoard: id => apply(model.resetBoard, [id, PRESETS, TYPES]),
    clearBoard: id => apply(model.clearBoard, [id]),
    takeStarters: () => apply(model.takeStarters, [PRESETS, TYPES]),
    setSetting: (key, value) => apply(model.setSetting, [key, value], false),
    // The board's filter bar, for a piece of the Journal that offers its own way to it (lib/boardScope.js).
    setFilter: (key, value) => apply(model.setSetting, [key, value], false),
    clearFilters: () => Object.entries(CLEARED).forEach(([k, v]) => apply(model.setSetting, [k, v], false)),
    undo,
    setEdit,
  }), [apply, commit, undo])

  const boards = useMemo(() => (enabled ? { ...state, board: model.currentBoard(state), edit, read, canUndo: undoCount > 0 } : null), [enabled, state, edit, read, undoCount])
  return [boards, api]
}
