// The Screener workspace's boards for one page (boardModel.js holds the rules). Read once from the
// member's preferences when they have answered, kept in React state, and written back 500 ms after
// the last change (a drag fires many). Nothing is written before the preferences were read, and
// nothing at all when the read failed: boards drawn from defaults must never replace stored ones. What another window saved
// is never written over (boardSync.js).
// The Journal's hook (journal-2-0/board/useJournalBoards.js) is the pattern.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import usePreferences, { beginPrefsOp } from '../../../hooks/usePreferences'
import { BOARD_PREF, BOARD_PREF_TABLET } from '../focus/board/boardModel'
import { jsonEqual } from '../../../lib/jsonMerge3'
import { SCREENER_CHART_PREF } from '../focus/screenerChartPrefs'
import * as model from './boardModel'
// Imported by name so the server's preference-key rail can read which keys this file writes
// (tests/test_preference_key_validation.py).
import { WORKSPACE_PREF, WORKSPACE_PREF_PHONE, WORKSPACE_PREF_TABLET } from './boardModel'
import { askSaved, mergeBoards, readBoards, shownHere } from './boardSync'
import { carryOver } from './carryOver'
import { OPTION_PRESETS, presetsFor } from './presets'
import { OPTIONS, STOCKS, sideOf } from './sides'
import { typesFor } from './widgetTypes'

export const SAVE_MS = 500
export const UNDO_DEPTH = 30
const seed = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`

// `tier` is 'tablet', 'phone' or null, fixed for the life of the component that calls this. `start`: the set of boards it
// opens on (sides.js); only a computer has more than the one.
export default function useScreenerWorkspace(tier = null, start = STOCKS) {
  const { prefs, setPref, loading, readFailed } = usePreferences()
  const tablet = tier === 'tablet', phone = tier === 'phone'
  const key = phone ? WORKSPACE_PREF_PHONE : tablet ? WORKSPACE_PREF_TABLET : WORKSPACE_PREF
  const ctx = useMemo(() => ({ presets: presetsFor(tier), types: typesFor(tier), tier }), [tier])
  const read = p => {
    const stored = p?.[key]
    // The page before this one had no board on a phone, so there is nothing to bring across.
    return stored || phone ? model.sanitize(stored, ctx)
      : carryOver({ board: tablet ? p?.[BOARD_PREF_TABLET] : p?.[BOARD_PREF], chart: p?.[SCREENER_CHART_PREF] }, ctx)
  }
  const [ready] = useState(() => !loading && !readFailed)
  const openSide = (from, side) => model.openSide(from, side, side === OPTIONS ? OPTION_PRESETS : ctx.presets, ctx.types)
  const [first] = useState(() => { const kept = read(ready ? prefs : null); return { kept, shown: openSide(kept, start) } })
  const [state, setState] = useState(first.shown)
  const [undoCount, setUndoCount] = useState(0)
  const [answered, setAnswered] = useState(ready)
  // 'saved' | 'saving' | 'failed' | 'too-big' | 'unread' (the preferences could not be read, so nothing is saved)
  const [save, setSave] = useState('saved')
  const stateRef = useRef(state)
  const undoRef = useRef([])
  const hydrated = useRef(ready)
  const timer = useRef(null)
  const dirty = useRef(false)
  const writeRef = useRef(null)
  const writes = useRef(0)
  // Another window may save these boards too (boardSync.js). `held`: what the server was last known to hold (null: nothing);
  // `from`: this window's boards when it last agreed with it, so what is different since is this window's own doing.
  const held = useRef(null), from = useRef(first.kept), open = useRef(0)
  const take = useCallback(saved => {
    const now = stateRef.current, next = shownHere(saved, now)
    from.current = now
    if (jsonEqual(next, shownHere(model.cleanState(now, ctx.types) || now, now))) return
    // Undo goes back through what was done here, never through what was done there.
    undoRef.current = undoRef.current.map(was => model.cleanState(mergeBoards(now, was, next), ctx.types) || was)
    from.current = next
    stateRef.current = next
    setState(next)
  }, [ctx])
  useEffect(() => {
    // `fresh`: ask first what the server holds. Not when the page is on its way out: there is no time to.
    writeRef.current = async fresh => {
      // `hydrated` is never set when the read failed, so this one guard covers both.
      if (!dirty.current || !hydrated.current) return
      const op = beginPrefsOp() // the member these boards belong to: another one signed in while it asks is never written to
      if (fresh) {
        // With a save of this window's own on its way, the answer may be from before it: `held` and `from` agree without it.
        const quiet = !open.current, sends = writes.current
        const theirs = readBoards(await askSaved(key), ctx.types)
        if (op.stale() || !dirty.current) return // it went out meanwhile, as the page was hidden
        if (theirs && quiet && sends === writes.current) held.current = theirs
      }
      const sent = stateRef.current
      const out = model.serialize(mergeBoards(from.current, sent, held.current), ctx)
      if (out === null) { setSave('too-big'); return }
      dirty.current = false
      open.current += 1
      // A call for each key, written out, so the server's preference-key rail can read them.
      const going = phone ? setPref(WORKSPACE_PREF_PHONE, out, op) : tablet ? setPref(WORKSPACE_PREF_TABLET, out, op) : setPref(WORKSPACE_PREF, out, op)
      const mine = ++writes.current
      // Said as saved only when the server has it. A later write holds everything an earlier one did, so the
      // last one answers for both; a change still waiting for its turn keeps "saving".
      const answer = ok => {
        open.current -= 1
        if (ok) {
          held.current = readBoards(out, ctx.types)
          from.current = sent
          if (stateRef.current === sent && !open.current) take(held.current)
        }
        if (mine !== writes.current) return
        if (!ok) { dirty.current = true; setSave('failed') } else if (!dirty.current) setSave('saved')
      }
      Promise.resolve(going).then(ok => answer(ok !== false), () => answer(false))
    }
  })
  const arm = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => writeRef.current?.(true), SAVE_MS)
  }, [])
  const commit = useCallback((next) => {
    stateRef.current = next
    setState(next)
    dirty.current = true
    setSave('saving')
    arm()
  }, [arm])
  // A side opened for the first time has its boards from then on: they are saved, before another window's save is looked at.
  useEffect(() => { if (ready && first.shown.boards !== first.kept.boards) commit(first.shown) }, [ready, first, commit]) // eslint-disable-line react-hooks/set-state-in-effect -- once, as the page opens
  useEffect(() => {
    if (hydrated.current || loading || readFailed) return
    hydrated.current = true
    // What was stored ALWAYS wins over anything done to the stand-in boards before it arrived: a
    // change to the defaults must never be written over a member's own boards.
    dirty.current = false
    clearTimeout(timer.current)
    undoRef.current = []
    // The side the member is on stays in front, one they went to before their boards had been read too.
    const kept = read(prefs), next = openSide(kept, sideOf(model.currentBoard(stateRef.current)))
    stateRef.current = next
    from.current = kept
    // Once per mount, when an external store (the preferences) answers.
    /* eslint-disable react-hooks/set-state-in-effect */
    setUndoCount(0)
    setAnswered(true)
    setSave('saved')
    setState(next)
    /* eslint-enable react-hooks/set-state-in-effect */
    if (next.boards !== kept.boards) commit(next)
  }, [loading, readFailed]) // eslint-disable-line react-hooks/exhaustive-deps -- `prefs` is read at the one moment it answers
  // What another window saved comes in with the preferences (lib/memberSync.js asks as this window is come back to). With a
  // change of this window's own still to go out, it is laid under that one as it is sent.
  const raw = prefs?.[key]
  useEffect(() => {
    const saved = hydrated.current && !open.current ? readBoards(raw, ctx.types) : null
    if (!saved || (held.current && jsonEqual(saved, held.current))) return
    held.current = saved
    if (!dirty.current) take(saved)
  }, [raw, answered, ctx, take])
  // Leaving the page, or hiding it, inside the 500 ms saves at once (as the Charts board does).
  useEffect(() => {
    const flush = () => { clearTimeout(timer.current); writeRef.current?.() }
    const onHide = () => { if (document.visibilityState === 'hidden') flush() }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onHide)
      flush()
    }
  }, [])

  // `remember: false` is for a change Undo should not walk back through (which board is open).
  const apply = useCallback((fn, args, remember = true) => {
    const prev = stateRef.current
    const next = fn(prev, ...args)
    if (next === prev) return false
    if (remember) {
      undoRef.current = [...undoRef.current.slice(-(UNDO_DEPTH - 1)), prev]
      setUndoCount(undoRef.current.length)
    }
    commit(next)
    return true
  }, [commit])
  const undo = useCallback(() => {
    const prev = undoRef.current.pop()
    if (!prev) return false
    setUndoCount(undoRef.current.length)
    commit(model.undoTo(prev, stateRef.current))
    return true
  }, [commit])

  const { types } = ctx
  const api = useMemo(() => ({
    pickBoard: id => apply(model.pickBoard, [id], false),
    // Answers whether it is in front now (not when the list of boards is full and this side has none).
    openSide: side => { apply(model.openSide, [side, side === OPTIONS ? OPTION_PRESETS : ctx.presets, types], false); return sideOf(model.currentBoard(stateRef.current)) === side },
    addWidget: (type, extra, chosen) => apply(model.addWidget, [type, seed(), types, extra, chosen]),
    removeWidget: id => apply(model.removeWidget, [id]),
    // Both answer where the widget went (`widget:tab`, or its new id), or null when it stayed: a list keeps its stock.
    tabInto: (id, into) => {
      if (!apply(model.tabInto, [id, into, seed()])) return null
      const host = model.currentBoard(stateRef.current).widgets.find(w => w.id === into)
      return `${into}:${host.wtabs[host.activeWtab - 1].id}`
    },
    untab: (id, tabId, chosen) => (apply(model.untab, [id, tabId, seed(), types, chosen]) ? model.currentBoard(stateRef.current).widgets.at(-1).id : null),
    replaceWidget: (id, next) => apply(model.replaceWidget, [id, next, types], model.isBoardEdit(stateRef.current, id, next)),
    // A widget writing its own state (its open screen, its timeframe) is not an edit to undo.
    setOpts: (id, opts) => apply(model.setWidget, [id, { opts }, types], false),
    setWidget: (id, patch) => apply(model.setWidget, [id, patch, types]),
    moveInColumn: (id, by) => apply(model.moveInColumn, [id, by]),
    dropWidget: (id, rect) => apply(model.dropWidget, [id, rect, types]),
    acceptBoxes: boxes => apply(model.acceptBoxes, [boxes, types]),
    tidyBoard: () => apply(model.tidyBoard, []),
    // Answers the board it made (null: the list is full), so the page can ask for its name.
    addBoard: name => (apply(model.addBoard, [name, seed()]) ? stateRef.current.boards.at(-1) : null),
    addPresetBoard: preset => apply(model.addPresetBoard, [preset, seed(), types]),
    duplicateBoard: id => apply(model.duplicateBoard, [id, seed()]),
    renameBoard: (id, name) => apply(model.renameBoard, [id, name]),
    deleteBoard: id => apply(model.deleteBoard, [id, Date.now()]),
    restoreBoard: id => apply(model.restoreBoard, [id, types]),
    moveBoard: (id, to) => apply(model.moveBoard, [id, to]),
    resetBoard: id => apply(model.resetBoard, [id, [...ctx.presets, ...OPTION_PRESETS], types]),
    clearBoard: id => apply(model.clearBoard, [id]),
    setSetting: (key, value) => apply(model.setSetting, [key, value], false),
    // For UCT Agent: the boards as they are this moment, and a change to them worked out whole. One step to undo.
    now: () => stateRef.current,
    takeBoards: change => apply(model.takeBoards, [change, types, Date.now()], Object.keys(change.set).length > 0),
    undo,
    saveNow: () => { setSave('saving'); clearTimeout(timer.current); writeRef.current?.(true) },
  }), [apply, undo, ctx, types])

  const workspace = useMemo(() => ({ ...state, board: model.currentBoard(state), side: sideOf(model.currentBoard(state)), deleted: model.deletedBoards(state), canUndo: undoCount > 0, save: readFailed ? 'unread' : save,
    // the member's own boards are still being read: a page draws no board yet (the default ones would flash, and scan)
    waiting: !answered && !readFailed }), [state, undoCount, save, readFailed, answered])
  return [workspace, api]
}
