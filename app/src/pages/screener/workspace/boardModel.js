// The Screener workspace's boards: the rules and nothing else. Pure functions over plain data.
//
//   state  = { boardId, boards: [board], settings }
//   board  = { id, name, preset, changed, widgets: [widget] }
//   widget = a CHARTS widget: { id, type, x, y, w, h, color, opts?, title?, wtabs?, activeWtab?, wtabOrder?, mainTabName? }
//
// A board is the Charts board (owner, 2026-12-22: the Screener matches the Charts section): 24 x 20
// cells locked to the window, Charts' own drop rule, repair and widget limit, and the widget object
// the Charts frame (charts/WidgetHost.jsx) mounts, tabs and colour link included. What is the
// Screener's: several boards in one saved document, and a Results widget that OWNS its screen
// (`opts.spec`), so a board can hold as many different screens as fit.
//
// The registry is handed in (`types`: { type: { w, h, minW, minH } }). A widget whose type this build
// does not know is KEPT, never dropped: an older build must not lose what a newer one placed.
import { MAX_BOARD_WIDGETS } from '../../charts/boardBound'
import { clampOne, healOverlaps, repackAroundMoved } from '../../charts/repackAroundMoved'
import { planPlacement } from '../../charts/placement/place'
import { fillGaps } from '../../charts/placement/arrange'
import { BASE_GROUPS, EXTRA_GROUPS, NOT_LINKED } from '../../charts/colorGroups'
import { closeWidgetTab } from '../../charts/widgetTabs'
import { redrawn } from './presets'
import { leadOf, onSide, sideFor, sideOf } from './sides'

export const WORKSPACE_PREF = 'screener_workspace'
// A tablet keeps boards of its own: arranging the tablet must never disturb the desktop.
export const WORKSPACE_PREF_TABLET = 'screener_workspace_tablet'
// So does a phone. Its board is one column: every widget the full width and one row tall (widgetTypes.js PHONE_TYPES),
// so where a widget stands is only its turn in the strip, and every rule below holds as it is.
export const WORKSPACE_PREF_PHONE = 'screener_workspace_phone'
export const VERSION = 1
export const COLS = 24
export const ROWS = 20
// The server pins every number below against its own copy (tests/test_screener_workspace_preference.py
// reads this file), so a state this file writes is never refused. The widget limit is Charts' own.
export const MAX_WIDGETS = MAX_BOARD_WIDGETS
export const MAX_BOARDS = 24
export const MAX_TABS = 12
export const MAX_NAME = 40
export const MAX_TITLE = 60
export const MAX_ID = 40
export const MAX_DEPTH = 14
export const MAX_KEYS = 400
export const MAX_LIST = 1000
export const MAX_TEXT = 8000
export const MAX_BYTES = 524288
export const FALLBACK_TYPE = Object.freeze({ w: 6, h: 8, minW: 2, minH: 3 })
export const DEFAULT_COLOR = 'A'
export const MAX_DELETED = 10
// Where deleted boards wait, newest first: `settings.deleted = [{ at, board }]`, so the server's check needs no change.
export const DELETED = 'deleted'
// The board last in front on each side: `settings.last = { stocks: id, options: id }`.
export const LAST = 'last'

const COLORS = [...BASE_GROUPS, ...EXTRA_GROUPS, NOT_LINKED]
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const int = v => (Number.isFinite(v) ? Math.round(v) : NaN)
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max).trim() : '')
const idOk = (v, lead = '') => typeof v === 'string' && v.length > lead.length && v.length <= MAX_ID && v.startsWith(lead) && /^[A-Za-z0-9_-]+$/.test(v)
const typeOk = v => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID && /^[A-Za-z0-9_.:-]+$/.test(v)
export const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const defOf = (types, type) => (types && types[type]) || FALLBACK_TYPE
const colorOf = v => (COLORS.includes(v) ? v : DEFAULT_COLOR)

// ── a widget's own options ──
// Plain JSON of any shape (a screen's filters nest), inside limits. What cannot be stored (a
// function, NaN, a value past a limit) is LEFT OUT, never cut short: half a list of filters or half
// a formula is a different screen, and a missing option falls back to its default.
const NOT_STORED = Symbol('not stored')
function plain(v, depth) {
  if (v === null || typeof v === 'boolean') return v
  if (typeof v === 'number') return Number.isFinite(v) ? v : NOT_STORED
  if (typeof v === 'string') return v.length <= MAX_TEXT ? v : NOT_STORED
  if (typeof v !== 'object' || depth >= MAX_DEPTH) return NOT_STORED
  if (Array.isArray(v)) {
    if (v.length > MAX_LIST) return NOT_STORED
    const list = v.map(x => plain(x, depth + 1))
    return list.includes(NOT_STORED) ? NOT_STORED : list
  }
  const keys = Object.keys(v)
  if (keys.length > MAX_KEYS) return NOT_STORED
  const out = {}
  for (const k of keys) {
    const kept = k.length <= MAX_TEXT ? plain(v[k], depth + 1) : NOT_STORED
    if (kept !== NOT_STORED) out[k] = kept
  }
  return out
}
export function cleanBag(raw) {
  if (!isObj(raw)) return null
  const out = plain(raw, 0)
  return out !== NOT_STORED && Object.keys(out).length ? out : null
}

function cleanTab(t) {
  if (!isObj(t) || !idOk(t.id) || !typeOk(t.type)) return null
  const name = text(t.name, MAX_TITLE)
  return { id: t.id, type: t.type, color: colorOf(t.color), opts: cleanBag(t.opts) || {}, ...(name ? { name } : {}) }
}

// ── one widget, made safe ── Null for anything that cannot be a widget.
export function cleanWidget(w, types) {
  if (!isObj(w) || !typeOk(w.type) || !idOk(w.id, 'w-')) return null
  const box = { x: int(w.x), y: int(w.y), w: int(w.w), h: int(w.h) }
  if (Object.values(box).some(Number.isNaN)) return null
  const placed = clampOne({ type: w.type, ...box }, COLS, ROWS, { [w.type]: defOf(types, w.type) })
  const title = text(w.title, MAX_TITLE)
  const mainTabName = text(w.mainTabName, MAX_TITLE)
  const opts = cleanBag(w.opts)
  const wtabs = []
  for (const raw of Array.isArray(w.wtabs) ? w.wtabs : []) {
    const t = wtabs.length < MAX_TABS ? cleanTab(raw) : null
    if (t && !wtabs.some(o => o.id === t.id)) wtabs.push(t)
  }
  const order = wtabs.length && Array.isArray(w.wtabOrder) ? [...new Set(w.wtabOrder)].filter(id => id === '__main__' || wtabs.some(t => t.id === id)) : []
  return {
    id: w.id, type: w.type, x: placed.x, y: placed.y, w: placed.w, h: placed.h, color: colorOf(w.color),
    ...(title ? { title } : {}), ...(opts ? { opts } : {}),
    ...(wtabs.length ? { wtabs, activeWtab: Number.isInteger(w.activeWtab) && w.activeWtab >= 0 && w.activeWtab <= wtabs.length ? w.activeWtab : 0 } : {}),
    ...(order.length ? { wtabOrder: order } : {}), ...(mainTabName ? { mainTabName } : {}),
  }
}

// Reading order: top to bottom, then left to right. A phone's single column is this order.
export const inOrder = widgets => [...widgets].sort((a, b) => a.y - b.y || a.x - b.x)

// A stored widget list, made safe: each cleaned, ids unique (the first wins), at most MAX_WIDGETS,
// and overlaps repaired by Charts' own rule. An empty list is a real board (a member may clear one).
export function cleanWidgets(list, types) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const raw of list) {
    if (out.length >= MAX_WIDGETS) break
    const w = cleanWidget(raw, types)
    if (w && !out.some(o => o.id === w.id)) out.push(w)
  }
  return healOverlaps(out, COLS, ROWS, types)
}

// ── ids ── `seed` is the caller's (a clock in the page, a counter in a test), so the model stays pure.
const newId = (lead, seed, taken) => {
  let n = 0
  let id = `${lead}${seed}`.slice(0, MAX_ID)
  while (taken.has(id)) { n += 1; const tail = `-${n}`; id = `${lead}${seed}`.slice(0, MAX_ID - tail.length) + tail }
  return id
}
const widgetIds = board => new Set(board.widgets.map(w => w.id))

// ── boards ──
function cleanBoard(b, types) {
  if (!isObj(b) || !idOk(b.id, 'b-')) return null
  const name = text(b.name, MAX_NAME)
  return name ? redrawn({ id: b.id, name, preset: typeOk(b.preset) ? b.preset : null, changed: b.changed === true, widgets: cleanWidgets(b.widgets, types) }) : null
}

// A preset as a board: `{ id, name, widgets: [{ type, x, y, w, h, color?, title?, opts? }] }`.
export function boardFromPreset(preset, id, types) {
  const widgets = (preset.widgets || []).map((w, i) => ({ ...w, id: `w-${id.slice(2, 30)}-${i + 1}` }))
  return { id, name: text(preset.name, MAX_NAME) || 'Board', preset: preset.id, changed: false, widgets: cleanWidgets(widgets, types) }
}

// What a member with nothing stored opens on: one board for each starter preset.
export function freshState({ presets = [], types = {} } = {}) {
  const starters = presets.filter(p => p.starter)
  const boards = (starters.length ? starters : presets.slice(0, 1)).slice(0, MAX_BOARDS).map(p => boardFromPreset(p, `b-${p.id}`.slice(0, MAX_ID), types))
  if (!boards.length) boards.push({ id: 'b-1', name: 'My board', preset: null, changed: false, widgets: [] })
  return { boardId: boards[0].id, boards, settings: {} }
}

// A state's boards, cleaned: readable, ids unique, within the limit. Null when none is left.
export function cleanState(v, types) {
  if (!isObj(v) || !Array.isArray(v.boards)) return null
  const boards = []
  for (const b of v.boards) {
    if (boards.length >= MAX_BOARDS) break
    const c = cleanBoard(b, types)
    if (c && !boards.some(o => o.id === c.id)) boards.push(c)
  }
  if (!boards.length) return null
  return { boardId: boards.some(b => b.id === v.boardId) ? v.boardId : boards[0].id, boards, settings: cleanBag(v.settings) || {} }
}

// Whatever was stored (a string from the preferences, an object, garbage), as a state the page can
// draw. Never throws. Anything unreadable is the fresh state.
export function sanitize(raw, ctx = {}) {
  let v = raw
  if (typeof v === 'string') { try { v = JSON.parse(v) } catch { v = null } }
  return cleanState(v, ctx.types || {}) || freshState(ctx)
}
// What is written to the preferences, or null when it is over what the server stores: the caller
// says so and keeps the last saved copy. Boards are never thrown away to make a save fit.
export function serialize(state, ctx) {
  const clean = sanitize(state, ctx)
  // Deleted boards give up their place first: they must never be why the boards in use cannot be saved.
  for (let deleted = clean.settings[DELETED] || []; ; deleted = deleted.slice(0, -1)) {
    const { [DELETED]: _all, ...settings } = clean.settings
    const out = JSON.stringify({ v: VERSION, ...clean, settings: deleted.length ? { ...settings, [DELETED]: deleted } : settings })
    if (new TextEncoder().encode(out).length <= MAX_BYTES) return out
    if (!deleted.length) return null
  }
}

export const currentBoard = state => state.boards.find(b => b.id === state.boardId) || state.boards[0]
const withBoard = (state, id, fn) => {
  let hit = false
  const boards = state.boards.map(b => {
    if (b.id !== id) return b
    const next = fn(b)
    if (next !== b) hit = true
    return next
  })
  return hit ? { ...state, boards } : state
}
const onCurrent = (state, fn) => withBoard(state, currentBoard(state).id, fn)
const edited = (board, widgets) => ({ ...board, widgets, changed: true })
const boxOf = w => ({ x: w.x, y: w.y, w: w.w, h: w.h })
const sameBox = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h

// ── actions on the open board: (state, ...) -> state. The same state back means "nothing to do". ──
export const pickBoard = (state, id) => (state.boards.some(b => b.id === id) && state.boardId !== id ? { ...state, boardId: id } : state)

// Where a new widget goes: the Charts board's own placement engine, told this board's widget sizes, so
// adding one here lands where it would there. Null when nothing on the board can make room.
// `resize` is what the engine asks of the widgets already there ([] when there was empty space).
export function roomFor(widgets, type, types) {
  const { place, mutations } = planPlacement(widgets, type, COLS, ROWS, types)
  return place ? { box: place, resize: mutations } : null
}
// Beside the widest widget, on its left and as tall: where the Charts board docks a ranking, a long list that needs the
// height. Null when that widget cannot spare the width.
export function roomBeside(widgets, type, types) {
  const near = widgets.reduce((a, b) => (a && a.w >= b.w ? a : b), null), size = types[type]
  if (!near || near.h < size.minH) return null
  const w = Math.max(size.minW, Math.min(size.w, Math.floor(near.w / 2)))
  if (near.w - w < (types[near.type]?.minW || 2)) return null
  return { box: { x: near.x, y: near.y, w, h: near.h }, resize: [{ id: near.id, x: near.x + w, y: near.y, w: near.w - w, h: near.h }] }
}
// A phone's: always the last turn. Closing a widget leaves its row empty, so the others close up first. Null when full.
export const rowOf = y => ({ x: 0, y, w: COLS, h: 1 })
export const roomInColumn = widgets => (widgets.length < Math.min(ROWS, MAX_WIDGETS)
  ? { box: rowOf(widgets.length), resize: inOrder(widgets).map((w, i) => ({ id: w.id, ...rowOf(i) })) } : null)
// `chosen`: a place the member was shown and chose (the ghost), in roomFor's shape.
export function addWidget(state, type, seed, types, extra = null, chosen = null) {
  if (!typeOk(type)) return state
  return onCurrent(state, board => {
    const room = board.widgets.length < MAX_WIDGETS ? chosen || roomFor(board.widgets, type, types) : null
    const made = room && cleanWidget({ ...(extra || {}), id: newId('w-', seed, widgetIds(board)), type, ...room.box }, types)
    if (!made) return board
    const resized = new Map(room.resize.map(r => [r.id, r]))
    return edited(board, [...board.widgets.map(w => (resized.has(w.id) ? { ...w, ...resized.get(w.id) } : w)), made])
  })
}
// Closing a widget moves nothing else: its space is left empty (Charts' rule, an owner decision).
export const removeWidget = (state, id) => onCurrent(state, board => (board.widgets.some(w => w.id === id) ? edited(board, board.widgets.filter(w => w.id !== id)) : board))
/** The tab of a widget that is in front: the widget itself, or one of its tabs. */
export const inFront = w => w.wtabs?.[(w.activeWtab || 0) - 1] || w

// A widget put in another's tabs, as the last one and in front. Tabs of its own come along, in their order.
export function tabInto(state, id, into, seed) {
  return onCurrent(state, board => {
    const src = board.widgets.find(w => w.id === id), host = board.widgets.find(w => w.id === into)
    const had = host?.wtabs || [], own = src?.wtabs || []
    if (!src || !host || src === host || had.length + 1 + own.length > MAX_TABS) return board
    const taken = new Set(had.map(t => t.id))
    const come = [{ type: src.type, color: src.color, opts: src.opts, name: src.mainTabName }, ...own].map(({ type, color, opts, name }) => {
      const tab = { id: newId('t-', seed, taken), type, color, ...(opts ? { opts } : {}), ...(name ? { name } : {}) }
      taken.add(tab.id)
      return tab
    })
    const next = { ...host, wtabs: [...had, ...come], activeWtab: had.length + 1 + (src.activeWtab || 0) }
    return edited(board, board.widgets.filter(w => w !== src).map(w => (w === host ? next : w)))
  })
}
// A tab given a place of its own on the board. Nothing changes when there is no room for it.
export function untab(state, id, tabId, seed, types, chosen = null) {
  const src = currentBoard(state).widgets.find(w => w.id === id)
  const tab = src?.wtabs?.find(t => t.id === tabId)
  if (!tab) return state
  const without = replaceWidget(state, id, closeWidgetTab(src, tabId), types)
  const made = addWidget(without, tab.type, seed, types, { color: tab.color, ...(tab.opts ? { opts: tab.opts } : {}), ...(tab.name ? { mainTabName: tab.name } : {}) }, chosen)
  return made === without ? state : made
}
// The frame hands back a whole widget (a tab added, a colour changed, an option set). Its place on
// the board is the board's own and is never taken from the frame.
export function replaceWidget(state, id, next, types) {
  return onCurrent(state, board => {
    const src = board.widgets.find(w => w.id === id)
    const made = src && isObj(next) ? cleanWidget({ ...next, id, ...boxOf(src) }, types) : null
    if (!made || JSON.stringify(made) === JSON.stringify(src)) return board
    return edited(board, board.widgets.map(w => (w.id === id ? made : w)))
  })
}
// Did the frame change the BOARD (a tab added or closed, a colour, a type), or did a widget write its
// own state (its screen, its timeframe, which tab is in front)? Only the first is a step for Undo.
export const shapeOf = w => JSON.stringify([w.type, w.color, w.mainTabName || null, w.wtabOrder || null, (w.wtabs || []).map(t => [t.id, t.type, t.color, t.name || null])])
export const isBoardEdit = (state, id, next) => {
  const src = currentBoard(state).widgets.find(w => w.id === id)
  return !!src && isObj(next) && shapeOf(src) !== shapeOf({ ...next, color: next.color ?? src.color })
}
export const setWidget = (state, id, patch, types) => {
  const src = currentBoard(state).widgets.find(w => w.id === id)
  return src && isObj(patch) ? replaceWidget(state, id, { ...src, ...patch }, types) : state
}
// A finished drag: Charts' drop rule. The dropped widget keeps its box, the rest re-tile around it,
// and a drop that leaves no room for everyone changes nothing.
export function dropWidget(state, id, rect, types) {
  return onCurrent(state, board => {
    const next = repackAroundMoved(board.widgets, id, rect, COLS, ROWS, types)
    return next === board.widgets || next.every((w, i) => sameBox(w, board.widgets[i])) ? board : edited(board, next)
  })
}
// A finished resize hands every box back (the widget and the neighbours that gave way). Taken only
// when it is still a whole board: every widget present, at least its minimum, inside, none overlapping.
export function acceptBoxes(state, boxes, types) {
  return onCurrent(state, board => {
    if (!Array.isArray(boxes)) return board
    const next = []
    for (const w of board.widgets) {
      const b = boxes.find(q => q && q.id === w.id)
      const c = b && cleanWidget({ ...w, ...boxOf(b) }, types)
      if (!c || !sameBox(c, b) || next.some(o => overlaps(o, c))) return board
      next.push(c)
    }
    return next.every((w, i) => sameBox(w, board.widgets[i])) ? board : edited(board, next)
  })
}
// A phone's widget moved `by` turns in the strip.
export const moveInColumn = (state, id, by) => onCurrent(state, board => {
  const turns = inOrder(board.widgets), at = turns.findIndex(w => w.id === id), to = Math.max(0, Math.min(at + by, turns.length - 1))
  if (at < 0 || at === to) return board
  turns.splice(to, 0, ...turns.splice(at, 1))
  return edited(board, board.widgets.map(w => ({ ...w, ...rowOf(turns.indexOf(w)) })))
})
// A board made on a computer, as a phone's: the widgets it can draw, in reading order (a tab counts where its widget
// sits), each with what it is set to. Null when a phone can draw none of them.
export function asColumn(board, types) {
  const all = inOrder(board.widgets).flatMap(w => [w, ...(w.wtabs || [])]).filter(w => types[w.type])
  return all.length ? { id: board.preset, name: board.name, widgets: all.slice(0, ROWS).map(({ type, opts }, i) => ({ type, ...(opts ? { opts } : {}), ...rowOf(i), color: DEFAULT_COLOR })) } : null
}
// Every widget grows into the empty space beside it (Charts' Tidy rule). Nothing else moves.
export const tidyBoard = state => onCurrent(state, board => {
  const grown = fillGaps(board.widgets, board.widgets.map(w => w.id), COLS, ROWS)
  return Object.keys(grown).length ? edited(board, board.widgets.map(w => (grown[w.id] ? { ...w, ...grown[w.id] } : w))) : board
})

// ── actions on the list of boards ──
// A name no board already has: "Swing", then "Swing (2)".
export function freeName(state, name, exceptId = null) {
  const base = text(name, MAX_NAME)
  const taken = new Set(state.boards.filter(b => b.id !== exceptId).map(b => b.name.toLowerCase()))
  if (!base || !taken.has(base.toLowerCase())) return base
  for (let n = 2; ; n++) {
    const tail = ` (${n})`
    const next = base.slice(0, MAX_NAME - tail.length).trim() + tail
    if (!taken.has(next.toLowerCase())) return next
  }
}
const boardIds = state => new Set(state.boards.map(b => b.id))
const withNewBoard = (state, board) => ({ ...state, boards: [...state.boards, board], boardId: board.id })
export function addBoard(state, name, seed) {
  const n = freeName(state, name)
  if (!n || state.boards.length >= MAX_BOARDS) return state
  return withNewBoard(state, { id: newId(leadOf(sideOf(currentBoard(state))), seed, boardIds(state)), name: n, preset: null, changed: false, widgets: [] })
}
export function addPresetBoard(state, preset, seed, types) {
  if (!preset || state.boards.length >= MAX_BOARDS) return state
  const board = boardFromPreset(preset, newId(leadOf(sideFor(preset, sideOf(currentBoard(state)))), seed, boardIds(state)), types)
  return withNewBoard(state, { ...board, name: freeName(state, board.name) })
}
export function duplicateBoard(state, id, seed) {
  const src = state.boards.find(b => b.id === id)
  if (!src || state.boards.length >= MAX_BOARDS) return state
  return withNewBoard(state, { ...src, id: newId(leadOf(sideOf(src)), seed, boardIds(state)), name: freeName(state, src.name) })
}
export const renameBoard = (state, id, name) => withBoard(state, id, board => {
  const n = freeName(state, name, id)
  return n && n !== board.name ? { ...board, name: n } : board
})
// The last board of a side is never deleted: the page always has one to show. A deleted one can be brought back.
export function deleteBoard(state, id, at = 0) {
  const board = state.boards.find(b => b.id === id), side = board ? onSide(state.boards, sideOf(board)) : []
  if (side.length <= 1) return state
  const i = side.indexOf(board), boards = state.boards.filter(b => b !== board)
  const next = { ...state, boards, boardId: state.boardId === id ? side[i ? i - 1 : 1].id : state.boardId }
  return board.widgets.length ? setSetting(next, DELETED, [{ at, board }, ...deletedBoards(next)].slice(0, MAX_DELETED)) : next
}
// A board back on the page (Undo) is not a deleted one, whatever the settings still say.
export const deletedBoards = state => (Array.isArray(state.settings[DELETED]) ? state.settings[DELETED] : [])
  .filter(d => isObj(d) && isObj(d.board) && idOk(d.board.id, 'b-') && text(d.board.name, MAX_NAME) && !state.boards.some(b => b.id === d.board.id))
export function restoreBoard(state, id, types) {
  const all = deletedBoards(state)
  const board = cleanBoard(all.find(d => d.board.id === id)?.board, types)
  if (!board || state.boards.length >= MAX_BOARDS) return state
  const rest = all.filter(d => d.board.id !== id)
  return setSetting(withNewBoard(state, { ...board, name: freeName(state, board.name) }), DELETED, rest.length ? rest : undefined)
}
// `to`: its place among the boards of its own side, which is what the tabs show.
export function moveBoard(state, id, to) {
  const board = state.boards.find(b => b.id === id), side = board ? onSide(state.boards, sideOf(board)) : []
  const at = side.indexOf(board), dest = Math.max(0, Math.min(int(to), side.length - 1))
  if (at < 0 || Number.isNaN(dest) || dest === at) return state
  side.splice(dest, 0, ...side.splice(at, 1))
  const turns = side.values()
  return { ...state, boards: state.boards.map(b => (sideOf(b) === sideOf(board) ? turns.next().value : b)) }
}
/** The other set of boards in front: the one that was open there last, else its first. A side with none yet gets its
 *  ready-made ones (`presets`). The same state back: it is in front already, or the list of boards is full. */
export function openSide(state, side, presets = [], types = {}) {
  const from = currentBoard(state), here = sideOf(from)
  if (here === side) return state
  let next = state
  if (!onSide(state.boards, side).length) {
    for (const p of presets.filter(x => x.starter)) {
      if (next.boards.length >= MAX_BOARDS) break
      const made = boardFromPreset(p, newId('b-', p.id, boardIds(next)), types)
      next = { ...next, boards: [...next.boards, { ...made, name: freeName(next, made.name) }] }
    }
    if (next === state) return state
  }
  const there = onSide(next.boards, side), last = isObj(state.settings[LAST]) ? state.settings[LAST] : {}
  return setSetting({ ...next, boardId: (there.find(b => b.id === last[side]) || there[0]).id }, LAST, { ...last, [here]: from.id })
}
// Back to the preset a board came from. Its name stays.
export const resetBoard = (state, id, presets, types) => withBoard(state, id, board => {
  const preset = (presets || []).find(p => p.id === board.preset)
  return preset && board.changed ? { ...boardFromPreset(preset, board.id, types), name: board.name } : board
})
export const clearBoard = (state, id) => withBoard(state, id, board => (board.widgets.length ? edited(board, []) : board))

// `board`, with what each widget and tab has written about itself on `now`. `moved`: { where one is on `board`: where it was
// on `now` } (`widget` or `widget:tab`), for one that went into or out of tabs.
export function asWritten(board, now, moved = {}) {
  const find = key => { const [id, tab] = key.split(':'), w = now?.widgets.find(x => x.id === id); return tab ? w?.wtabs?.find(t => t.id === tab) : w }
  const kept = (part, key) => {
    const is = find(moved[key] || key), { opts: _was, ...rest } = part
    return !is || is.type !== part.type ? part : is.opts ? { ...rest, opts: is.opts } : rest
  }
  const ids = w => (w?.wtabs || []).map(t => t.id).join()
  return { ...board, widgets: board.widgets.map(w => {
    const is = find(w.id), front = w.wtabs && ids(is) === ids(w) ? { activeWtab: is.activeWtab } : {} // the same tabs: the one in front stays
    return { ...kept(w, w.id), ...(w.wtabs ? { wtabs: w.wtabs.map(t => kept(t, `${w.id}:${t.id}`)) } : {}), ...front }
  }) }
}
// Boards handed in whole, by id (null: that one goes), and the one to open: a change UCT Agent worked out on these boards
// (boardAgent.js), or its undo. A widget keeps what it has written about itself since the change was worked out.
export function takeBoards(state, { open, set, moved }, types, at = 0) {
  let next = state
  for (const [id, board] of Object.entries(set)) {
    const now = next.boards.find(b => b.id === id)
    if (!board) { next = deleteBoard(next, id, at); continue }
    const made = cleanBoard(asWritten(board, now, moved), types)
    if (made && (now || next.boards.length < MAX_BOARDS)) next = { ...next, boards: now ? next.boards.map(b => (b === now ? made : b)) : [...next.boards, made] }
  }
  return pickBoard(next, open)
}

// Undo goes back through what a member did to their BOARDS. What a widget wrote about itself since
// (the screen it has open, its timeframe) and the page's settings are not steps to undo, so they stay
// as they are now: undoing a move must not also put back the screen that was open before it. Nor does it take away the
// boards of a side that was first opened since.
export function undoTo(prev, now) {
  const since = [...new Set(now.boards.map(sideOf))].filter(side => !onSide(prev.boards, side).length)
  const boards = [...prev.boards.map(b => asWritten(b, now.boards.find(x => x.id === b.id))), ...now.boards.filter(b => since.includes(sideOf(b)))].slice(0, MAX_BOARDS)
  const boardId = boards.some(b => b.id === now.boardId) ? now.boardId : prev.boardId
  return { ...prev, boards, boardId, settings: now.settings }
}

export function setSetting(state, key, value) {
  if (!typeOk(key)) return state
  const settings = { ...state.settings }
  if (value === undefined) delete settings[key]; else settings[key] = value
  const next = cleanBag(settings) || {}
  return JSON.stringify(next) === JSON.stringify(state.settings) ? state : { ...state, settings: next }
}
