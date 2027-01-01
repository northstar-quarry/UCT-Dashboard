// The Journal workspace's boards: the rules and nothing else. Pure functions over plain data, no
// React. The structure is the Screener scan board's (screener/focus/board/boardModel.js); what
// differs is the page: a journal board SCROLLS (12 columns, as many rows as it needs, widgets
// settle upward), a member keeps several boards, and a widget type can be on a board many times.
//
//   state  = { boardId, boards: [board], settings }
//   board  = { id, name, preset, changed, widgets: [widget] }
//   widget = { id, type, x, y, w, h, title?, opts? }
//
// The widget registry is handed in (`types`: { type: { minW, minH, w, h } }) so this file knows
// nothing about what a widget draws. A widget whose type this build does not know is KEPT, never
// dropped: a member who opens the journal on an older build must not lose what a newer one placed.
// It is drawn as a plain card that says so (JournalBoard.jsx).

export const BOARDS_PREF = 'journal_boards'
// A tablet keeps boards of its own: a desktop arrangement is too tight at tablet width, and
// arranging the tablet must never disturb the desktop.
export const BOARDS_PREF_TABLET = 'journal_boards_tablet'
export const VERSION = 1
export const COLS = 12
// The server pins every number below against its own copy (tests/test_journal_boards_preference.py
// reads this file), so a state this file writes is never refused.
export const MAX_BOARDS = 24
export const MAX_WIDGETS = 40
export const MAX_ROWS = 400
export const MAX_NAME = 40
export const MAX_TITLE = 60
export const MAX_ID = 40
export const MAX_OPTS = 24
export const MAX_OPT_TEXT = 200
export const MAX_OPT_LIST = 30
export const MAX_SETTINGS = 60
export const MAX_BYTES = 131072
// What an unknown widget type may be squeezed to.
export const FALLBACK_TYPE = Object.freeze({ minW: 2, minH: 2, w: 4, h: 3 })

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const int = v => (Number.isFinite(v) ? Math.round(v) : NaN)
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const idOk = (v, lead) => typeof v === 'string' && v.length > lead.length && v.length <= MAX_ID && v.startsWith(lead) && /^[A-Za-z0-9_-]+$/.test(v)
const typeOk = v => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID && /^[A-Za-z0-9_.:-]+$/.test(v)
export const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const defOf = (types, type) => (types && types[type]) || FALLBACK_TYPE

// ── values a widget or the settings window may keep ──
// A flat bag: text, a finite number, true / false, null, or a short list of text and numbers.
// Anything else (a nested object, a function, NaN) is dropped, never guessed at.
const scalar = v => (typeof v === 'string' ? v.slice(0, MAX_OPT_TEXT) : typeof v === 'boolean' || v === null ? v : typeof v === 'number' && Number.isFinite(v) ? v : undefined)
export function cleanBag(raw, max = MAX_OPTS) {
  if (!isObj(raw)) return null
  const out = {}
  let n = 0
  for (const [k, v] of Object.entries(raw)) {
    if (n >= max) break
    if (!typeOk(k)) continue
    let kept
    if (Array.isArray(v)) kept = v.slice(0, MAX_OPT_LIST).map(scalar).filter(x => typeof x === 'string' || typeof x === 'number')
    else kept = scalar(v)
    if (kept === undefined) continue
    out[k] = kept
    n += 1
  }
  return n ? out : null
}

// ── one widget, made safe ──
// Whole numbers, inside the 12 columns, at least its minimum size. Null for anything that cannot
// be a widget.
export function cleanWidget(w, types) {
  if (!isObj(w) || !typeOk(w.type) || !idOk(w.id, 'w-')) return null
  const def = defOf(types, w.type)
  let x = int(w.x), y = int(w.y), cw = int(w.w), h = int(w.h)
  if ([x, y, cw, h].some(Number.isNaN)) return null
  cw = Math.max(def.minW, Math.min(cw, COLS))
  h = Math.max(def.minH, Math.min(h, MAX_ROWS))
  x = Math.max(0, Math.min(x, COLS - cw))
  y = Math.max(0, Math.min(y, MAX_ROWS - h))
  const title = text(w.title, MAX_TITLE)
  const opts = cleanBag(w.opts)
  return { id: w.id, type: w.type, x, y, w: cw, h, ...(title ? { title } : {}), ...(opts ? { opts } : {}) }
}

// Reading order: top to bottom, then left to right. The phone's single column and the keyboard's
// order are both this.
export const inOrder = widgets => [...widgets].sort((a, b) => a.y - b.y || a.x - b.x)
/** Which of `list` stand two to a row on a phone: small ones that follow each other, two by two. One left over keeps the
 *  whole row, so nothing ever sits beside a hole. */
export function pairsOf(list, small) {
  const out = new Set()
  for (let i = 0; i + 1 < list.length; i++) {
    if (!small(list[i]) || !small(list[i + 1])) continue
    out.add(list[i].id); out.add(list[i + 1].id); i++
  }
  return out
}

// ── off the grid: a tab in another widget's slot, or a widget floating over the board ──
// Both live in the widget's own flat options, so a stored board keeps its shape (the server checks shape only):
//   opts.dock = the id of the widget whose slot it is a tab in      opts.tab = (on that host) the open tab's id
//   opts.float = true, with opts.fx / fy / fw / fh its box in pixels from the board's top left
// A widget off the grid keeps a valid x, y, w, h (where it goes back to), but takes no room and blocks nothing.
export const FLOAT_MIN = Object.freeze({ w: 240, h: 160 })
export const FLOAT_MAX = Object.freeze({ x: 4000, y: 8000, w: 1600, h: 1200 })
export const FLOAT_KEYS = Object.freeze(['float', 'fx', 'fy', 'fw', 'fh'])
export const isDocked = w => typeof w?.opts?.dock === 'string'
export const isFloating = w => w?.opts?.float === true
export const isPlaced = w => !isDocked(w) && !isFloating(w)
// The tabs of one slot in the order they show: the host first, then what was docked into it, in board order.
export const tabsOf = (widgets, hostId) => {
  const host = widgets.find(w => w.id === hostId)
  return host ? [host, ...widgets.filter(w => w.opts?.dock === hostId)] : []
}
// The tab a slot shows: its host's `tab` when that is still one of its tabs, else the host itself.
export const openTab = (widgets, hostId) => {
  const tabs = tabsOf(widgets, hostId)
  return tabs.find(t => t.id === tabs[0]?.opts?.tab) || tabs[0] || null
}
const clampInt = (v, lo, hi, fallback) => (Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : fallback)
export const floatBox = (o = {}) => ({
  fx: clampInt(o.fx, 0, FLOAT_MAX.x, 24), fy: clampInt(o.fy, 0, FLOAT_MAX.y, 24),
  fw: clampInt(o.fw, FLOAT_MIN.w, FLOAT_MAX.w, 420), fh: clampInt(o.fh, FLOAT_MIN.h, FLOAT_MAX.h, 300),
})
const withOpts = (w, patch) => {
  const opts = { ...(w.opts || {}) }
  for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete opts[k]; else opts[k] = v }
  const { opts: _was, ...rest } = w
  return Object.keys(opts).length ? { ...rest, opts } : rest
}
// `pop`: the widget was open in its own window when the board was last saved (JournalWorkspace offers to reopen it).
const OFF_GRID = Object.freeze({ dock: undefined, tab: undefined, float: undefined, fx: undefined, fy: undefined, fw: undefined, fh: undefined, pop: undefined })
// Whatever was stored, made consistent: a tab whose host is gone, off the grid itself or the widget itself goes back
// on the grid; a host's open tab that is not one of its tabs is forgotten; a floating box is brought inside its limits.
function repairOffGrid(list) {
  const byId = new Map(list.map(w => [w.id, w]))
  let out = list.map((w) => {
    if (isDocked(w)) {
      const host = byId.get(w.opts.dock)
      if (!host || host.id === w.id || !isPlaced(host)) return withOpts(w, { dock: undefined })
      return isFloating(w) ? withOpts(w, { ...FLOAT_KEYS.reduce((a, k) => ({ ...a, [k]: undefined }), {}) }) : w
    }
    if (isFloating(w)) return withOpts(w, floatBox(w.opts))
    return w
  })
  out = out.map(w => (typeof w.opts?.tab === 'string' && !out.some(t => t.id === w.opts.tab && t.opts?.dock === w.id) ? withOpts(w, { tab: undefined }) : w))
  return out
}

// Every widget settles upward until it rests on the top edge or on another widget, in reading
// order, so a board never holds an empty band. Two widgets a stored layout put on top of each other
// come apart here (the later one drops below), so a board that can be read can always be drawn.
export function settle(widgets) {
  const placed = []
  const off = widgets.filter(w => !isPlaced(w))
  for (const w of inOrder(widgets.filter(isPlaced))) {
    let y = 0
    for (const o of placed) {
      if (o.x < w.x + w.w && w.x < o.x + o.w) y = Math.max(y, o.y + o.h)
    }
    placed.push({ ...w, y })
  }
  return [...placed, ...off]
}

// A stored widget list, made safe: each cleaned, ids unique (the first wins), at most MAX_WIDGETS,
// settled. An empty list is a real board (a member may clear one), so it is [] and never null.
export function cleanWidgets(list, types) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const raw of list) {
    if (out.length >= MAX_WIDGETS) break
    const w = cleanWidget(raw, types)
    if (w && !out.some(o => o.id === w.id)) out.push(w)
  }
  return settle(repairOffGrid(out))
}

// A widget the board no longer has becomes what replaced it, in the same place, with the name and the look the member gave
// it. The old tiles of the open book were several for one: one replacement stands for them all, and a board that shows the
// open book, which holds that strip, needs none. Nothing else a member put on a board is ever taken off it.
const ONE_FOR_ALL = Object.freeze(['open-summary', 'open-book'])
function replaceRetired(list, retired) {
  if (!Array.isArray(list) || !list.some(w => isObj(w) && Object.hasOwn(retired, w.type))) return list
  const has = new Set(list.filter(isObj).map(w => (Object.hasOwn(retired, w.type) ? null : w.type)))
  if (has.has('open-book') || list.some(w => isObj(w) && retired[w.type] === 'open-book')) has.add('open-summary')
  return list.flatMap((w) => {
    if (!isObj(w) || !Object.hasOwn(retired, w.type)) return [w]
    const type = retired[w.type]
    if (ONE_FOR_ALL.includes(type)) {
      if (has.has(type)) return []
      has.add(type)
    }
    return [{ ...w, type }]
  })
}

export const rowsOf = widgets => widgets.filter(isPlaced).reduce((n, w) => Math.max(n, w.y + w.h), 0)
export const copyWidgets = ws => ws.map(w => ({ ...w, ...(w.opts ? { opts: { ...w.opts } } : {}) }))

// ── ids ──
// `seed` is the caller's (a clock in the page, a counter in a test), so the model stays pure.
const newId = (lead, seed, taken) => {
  let n = 0
  let id = `${lead}${seed}`
  while (taken.has(id)) { n += 1; id = `${lead}${seed}-${n}` }
  return id.slice(0, MAX_ID)
}
const widgetIds = board => new Set(board.widgets.map(w => w.id))
// The parts of the trading day a board can be for. At most one board holds each.
export const SESSIONS = Object.freeze(['premarket', 'market', 'postclose'])
const sessionOf = v => (SESSIONS.includes(v) ? v : null)
// Written only when set, so a board that is for no part of the day is stored exactly as before.
const withSession = (board, session) => { const { session: _was, ...rest } = board; return session ? { ...rest, session } : rest }

// ── boards ──
// The tab each slot was last showing, where that tab is still one of the slot's.
function withOpenTabs(widgets, stored) {
  const open = new Map((Array.isArray(stored) ? stored : []).filter(isObj).map(w => [w.id, w.opts?.tab]))
  return widgets.map((w) => {
    const tab = open.get(w.id)
    return typeof tab === 'string' && widgets.some(t => t.id === tab && t.opts?.dock === w.id) ? withOpts(w, { tab }) : w
  })
}
function cleanBoard(b, types, retired, presets) {
  if (!isObj(b) || !idOk(b.id, 'b-')) return null
  const name = text(b.name, MAX_NAME)
  if (!name) return null
  // A board the member never changed is its preset, so it takes the preset's layout as it is today.
  const kept = replaceRetired(b.widgets, retired)
  const preset = b.changed !== true ? presets.find(p => p.id === b.preset) : null
  const widgets = preset ? withOpenTabs(boardFromPreset(preset, b.id, types).widgets, b.widgets) : cleanWidgets(kept, types)
  return {
    id: b.id, name,
    preset: typeOk(b.preset) ? b.preset : null,
    changed: b.changed === true,
    widgets,
    ...(sessionOf(b.session) ? { session: b.session } : {}),
  }
}

// A preset as a board: `{ id, name, widgets: [{ type, x, y, w, h, title?, opts? }] }`.
// `tabOf`: the place in the preset's list of the widget whose slot this one shares, as a tab.
export function boardFromPreset(preset, id, types) {
  const list = preset.widgets || []
  const idAt = i => `w-${id.slice(2)}-${i + 1}`.slice(0, MAX_ID)
  const widgets = list.map(({ tabOf, ...w }, i) => ({ ...w, id: idAt(i), ...(list[tabOf] ? { opts: { ...(w.opts || {}), dock: idAt(tabOf) } } : {}) }))
  return withSession({ id, name: text(preset.name, MAX_NAME) || 'Board', preset: preset.id, changed: false, widgets: cleanWidgets(widgets, types) }, sessionOf(preset.session))
}

// What a member with nothing stored opens on: one board for each starter preset.
export function freshState(presets, types) {
  const starters = (presets || []).filter(p => p.starter).slice(0, MAX_BOARDS)
  const use = starters.length ? starters : (presets || []).slice(0, 1)
  const boards = use.map(p => boardFromPreset(p, `b-${p.id}`.slice(0, MAX_ID), types))
  if (!boards.length) boards.push({ id: 'b-1', name: 'My board', preset: null, changed: false, widgets: [] })
  return { boardId: boards[0].id, boards, settings: { sections: 1, tidy: 1 } }
}
// The boards that stand for the Journal's old pages (`section: true` presets), given ONCE to a member whose boards are
// older than them, before their own. `settings.sections` remembers it, so one they delete stays deleted.
export function withSections(state, presets, types) {
  if (state.settings.sections === 1) return state
  const taken = boardIds(state)
  const made = presets.filter(p => p.section && !state.boards.some(b => b.preset === p.id))
    .slice(0, Math.max(0, MAX_BOARDS - state.boards.length))
    .map(p => boardFromPreset(p, newId('b-', p.id, taken), types))
    .map(b => ({ ...b, name: freeName(state, b.name) }))
    .map(b => (b.session && state.boards.some(o => o.session === b.session) ? withSession(b, null) : b))
  return { ...state, boards: [...made, ...state.boards], settings: { ...state.settings, sections: 1 } }
}

// The starter boards were cut from eight to six on 2026-12-28: Overview, Edge and Risk became one, Performance. Done ONCE
// to boards from before that (`settings.tidy`). Nothing a member changed, named or made is touched: those of the three that
// are still exactly what they were given become the one, and every other board stays. 1: done. 2: a starter they changed
// has a new layout they do not have, so the new set is offered to them (BoardLead.jsx, takeStarters below) and nothing is
// taken.
const WAS = Object.freeze({ overview: 'Overview', edge: 'Edge', risk: 'Risk' })      // the names they were given
const FOLDED = Object.freeze(Object.keys(WAS))
// The starters whose own layout changed that day, and the board that holds the new one.
const REDONE = Object.freeze([...FOLDED, 'today', 'calendar'])
export function tidied(state, presets, types) {
  if (state.settings.tidy) return state
  const perf = presets.find(p => p.id === 'overview')
  const folds = b => FOLDED.includes(b.preset) && !b.changed && b.name === WAS[b.preset]
  // An Overview they only gave a name is laid out anew already (cleanBoard): the other two go into it.
  const first = is => state.boards.find(is)
  const at = first(b => b.preset === 'overview' && folds(b)) || first(b => b.preset === 'overview' && !b.changed) || first(folds)
  let { boards, boardId } = state
  if (perf && at) {
    const rest = { ...state, boards: state.boards.filter(b => b !== at && !folds(b)) }
    const own = folds(at) ? freeName(rest, perf.name) : at.name
    const session = at.session || state.boards.filter(folds).find(b => b.session)?.session || null
    const made = withSession({ ...boardFromPreset(perf, at.id, types), name: own }, session)
    if (state.boards.some(b => folds(b) && b.id === boardId)) boardId = made.id
    boards = state.boards.filter(b => b === at || !folds(b)).map(b => (b === at ? made : b))
    // it stood after Compass only because that was the old order
    const i = boards.indexOf(made)
    if (i > 0 && boards[i - 1].preset === 'compass') boards = [...boards.slice(0, i - 1), made, boards[i - 1], ...boards.slice(i + 1)]
  }
  const has = id => boards.some(b => b.preset === id && !b.changed)
  const missing = boards.some(b => b.changed && REDONE.includes(b.preset) && !has(FOLDED.includes(b.preset) ? 'overview' : b.preset))
  return { ...state, boards, boardId, settings: { ...state.settings, tidy: missing ? 2 : 1 } }
}
/** The starter boards as they are today, first and in order; whatever else the member has follows. A board they changed
 *  keeps everything on it: one whose starter was redone stands on its own from then on ("My Today"), beside the new one.
 *  Undo brings back the line-up from before. */
export function takeStarters(state, presets, types) {
  const taken = boardIds(state)
  const here = currentBoard(state)
  let room = MAX_BOARDS - state.boards.length      // nobody's board is ever dropped to make room for one of ours
  const first = presets.filter(p => p.starter).flatMap((p) => {
    const same = state.boards.find(b => b.preset === p.id && (!b.changed || !REDONE.includes(p.id)))
    if (same) return [same]
    if (room < 1) return []
    room -= 1
    const id = newId('b-', p.id, taken)
    taken.add(id)
    const b = boardFromPreset(p, id, types)
    // the part of the day one of their other boards is for stays with that board
    return [b.session && state.boards.some(o => o.session === b.session && o.preset !== p.id) ? withSession(b, null) : b]
  })
  const made = first.filter(b => !state.boards.includes(b))
  const kept = state.boards.filter(b => !first.includes(b)).map((b) => {
    if (!made.some(o => o.preset === b.preset)) return b
    const name = made.some(o => o.name === b.name) ? freeName({ boards: [...first, ...state.boards] }, `My ${b.name}`.slice(0, MAX_NAME)) : b.name
    return withSession({ ...b, name, preset: null }, made.some(o => o.session && o.session === b.session) ? null : b.session)
  })
  const boards = [...first, ...kept]
  const open = boards.find(b => here.preset && b.preset === here.preset) || boards.find(b => b.id === here.id) || boards[0]
  return { ...state, boards, boardId: open.id, settings: { ...state.settings, tidy: 1 } }
}

// Whatever was stored (a string from the preferences, an object, garbage), as a state the page can
// draw. Never throws. Anything unreadable is the fresh state.
export function sanitize(raw, { presets = [], types = {}, retired = {} } = {}) {
  let v = raw
  if (typeof v === 'string') { try { v = JSON.parse(v) } catch { v = null } }
  if (!isObj(v) || !Array.isArray(v.boards)) return freshState(presets, types)
  const boards = []
  for (const b of v.boards) {
    if (boards.length >= MAX_BOARDS) break
    const c = cleanBoard(b, types, retired, presets)
    // the first board stored for a part of the day keeps it
    if (c && !boards.some(o => o.id === c.id)) boards.push(c.session && boards.some(o => o.session === c.session) ? withSession(c, null) : c)
  }
  if (!boards.length) return freshState(presets, types)
  return {
    boardId: boards.some(b => b.id === v.boardId) ? v.boardId : boards[0].id,
    boards,
    settings: cleanBag(v.settings, MAX_SETTINGS) || {},
  }
}
// What is written to the preferences.
export const serialize = (state, ctx) => JSON.stringify({ v: VERSION, ...sanitize(state, ctx) })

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

// ── actions on the open board: (state, ...) -> state. The same state back means "nothing to do". ──
export const pickBoard = (state, id) => (state.boards.some(b => b.id === id) && state.boardId !== id ? { ...state, boardId: id } : state)

// A new widget goes in the first gap wide enough for it, reading down the board; when no gap is
// free, under everything.
export function openSlot(widgets, w, h) {
  const bottom = rowsOf(widgets)
  for (let y = 0; y <= bottom; y++) {
    for (let x = 0; x + w <= COLS; x++) {
      const box = { x, y, w, h }
      if (!widgets.some(o => isPlaced(o) && overlaps(o, box))) return { x, y }
    }
  }
  return { x: 0, y: bottom }
}
export function addWidget(state, type, seed, types, extra = null) {
  if (!typeOk(type)) return state
  return onCurrent(state, board => {
    if (board.widgets.length >= MAX_WIDGETS) return board
    const def = defOf(types, type)
    const w = Math.max(def.minW, Math.min(def.w, COLS))
    const h = Math.max(def.minH, def.h)
    const id = newId('w-', seed, widgetIds(board))
    const made = cleanWidget({ ...(extra || {}), id, type, ...openSlot(board.widgets, w, h), w, h }, types)
    if (!made) return board
    // Added as a tab (`extra.opts.dock`): into a slot on this board, and opened there; anywhere else it goes on the grid.
    const host = isDocked(made) ? board.widgets.find(o => o.id === made.opts.dock) : null
    if (isDocked(made) && !(host && isPlaced(host))) return edited(board, settle([...board.widgets, withOpts(made, { dock: undefined })]))
    if (host) return edited(board, settle([...board.widgets.map(o => (o.id === host.id ? withOpts(o, { tab: made.id }) : o)), made]))
    return edited(board, settle([...board.widgets, made]))
  })
}
export const removeWidget = (state, id, types) => onCurrent(state, board => (
  board.widgets.some(w => w.id === id) ? edited(board, settle(leaveSlot(board.widgets, id, types).filter(w => w.id !== id))) : board))
// A widget leaving its place (removed, floated, docked elsewhere): when it hosts tabs, its first tab takes over the
// slot, box and all, and the others become that one's tabs; when it is a tab that was open, its slot shows its host.
function leaveSlot(widgets, id, types) {
  const src = widgets.find(w => w.id === id)
  if (!src) return widgets
  if (isDocked(src)) return widgets.map(w => (w.id === src.opts.dock && w.opts?.tab === id ? withOpts(w, { tab: undefined }) : w))
  const tabs = tabsOf(widgets, id).slice(1)
  if (!tabs.length) return widgets
  const heir = tabs[0]
  const open = typeof src.opts?.tab === 'string' && src.opts.tab !== heir.id && tabs.some(t => t.id === src.opts.tab) ? src.opts.tab : undefined
  return widgets.map((w) => {
    // cleaned, so the slot grows to the heir's own minimum when the host was smaller (settle then moves what is in the way)
    if (w.id === heir.id) return cleanWidget(withOpts({ ...w, x: src.x, y: src.y, w: src.w, h: src.h }, { dock: undefined, tab: open }), types) || w
    if (w.opts?.dock === id) return withOpts(w, { dock: heir.id })
    if (w.id === id) return withOpts(w, { tab: undefined })
    return w
  })
}

// Into another widget's slot, as a tab (opened). What it hosted comes along as tabs of the same slot.
export function dockWidget(state, id, hostId, types) {
  return onCurrent(state, board => {
    const src = board.widgets.find(w => w.id === id)
    const host = board.widgets.find(w => w.id === hostId)
    if (!src || !host || id === hostId || !isPlaced(host) || src.opts?.dock === hostId) return board
    // A tab moving from another slot first leaves it (that slot shows its host again).
    const base = isDocked(src) ? leaveSlot(board.widgets, id, types) : board.widgets
    // The newest tab is last: a slot's tabs read in the order they were added (tabsOf reads board order).
    // What it hosted follows right behind it.
    const kids = base.filter(w => w.opts?.dock === id)
    const moved = [...base.filter(w => w.id !== id && w.opts?.dock !== id), base.find(w => w.id === id), ...kids].map((w) => {
      if (w.id === id) return cleanWidget(withOpts(w, { ...OFF_GRID, dock: hostId }), types)
      if (w.opts?.dock === id) return withOpts(w, { dock: hostId })
      if (w.id === hostId) return withOpts(w, { tab: id })
      return w
    })
    return edited(board, settle(moved))
  })
}
// Out of its slot and back on the board, in the first gap that fits it.
export function undockWidget(state, id, types) {
  return onCurrent(state, board => {
    const src = board.widgets.find(w => w.id === id)
    if (!src || !isDocked(src)) return board
    const rest = leaveSlot(board.widgets, id, types).filter(w => w.id !== id)
    const back = cleanWidget({ ...withOpts(src, { dock: undefined }), ...openSlot(rest, src.w, src.h) }, types)
    return back ? edited(board, settle([...rest, back])) : board
  })
}
// Which tab a slot shows. The host's own id shows the host.
export function pickTab(state, hostId, tabId) {
  return onCurrent(state, board => {
    const host = board.widgets.find(w => w.id === hostId)
    if (!host || !tabsOf(board.widgets, hostId).some(t => t.id === tabId)) return board
    const next = tabId === hostId ? undefined : tabId
    if ((host.opts?.tab || undefined) === next) return board
    // Looking at another tab is not a change to the board: it still takes its preset's layout as that is today.
    return { ...board, widgets: board.widgets.map(w => (w.id === hostId ? withOpts(w, { tab: next }) : w)) }
  })
}
// The board an address asks for, with the widget it names showing when that sits behind another tab. Opening is not a
// change to the board, so it is never marked as one.
export function openAt(state, boardId, widgetId = null) {
  const next = pickBoard(state, boardId)
  const w = widgetId ? currentBoard(next).widgets.find(x => x.id === widgetId) : null
  if (!w) return next
  const was = currentBoard(next).changed
  const shown = pickTab(next, isDocked(w) ? w.opts.dock : w.id, w.id)
  return shown === next ? next : withBoard(shown, boardId, b => ({ ...b, changed: was }))
}
// Over the board, at a box in pixels (from the board's top left). What it hosted stays in the slot.
export function floatWidget(state, id, box, types) {
  return onCurrent(state, board => {
    const src = board.widgets.find(w => w.id === id)
    if (!src || isFloating(src)) return board
    const rest = leaveSlot(board.widgets, id, types)
    return edited(board, settle(rest.map(w => (w.id === id ? cleanWidget(withOpts(w, { ...OFF_GRID, float: true, ...floatBox(box) }), types) : w))))
  })
}
export function moveFloat(state, id, box) {
  return onCurrent(state, board => {
    const src = board.widgets.find(w => w.id === id)
    if (!src || !isFloating(src)) return board
    const next = floatBox({ ...src.opts, ...box })
    if (FLOAT_KEYS.slice(1).every(k => src.opts[k] === next[k])) return board
    return edited(board, board.widgets.map(w => (w.id === id ? withOpts(w, next) : w)))
  })
}
// Back onto the board's grid, in the first gap that fits it.
export function dropFloat(state, id, types) {
  return onCurrent(state, board => {
    const src = board.widgets.find(w => w.id === id)
    if (!src || !isFloating(src)) return board
    const rest = board.widgets.filter(w => w.id !== id)
    const back = cleanWidget({ ...withOpts(src, OFF_GRID), ...openSlot(rest, src.w, src.h) }, types)
    return back ? edited(board, settle([...rest, back])) : board
  })
}
export function duplicateWidget(state, id, seed, types) {
  return onCurrent(state, board => {
    const src = board.widgets.find(w => w.id === id)
    if (!src || board.widgets.length >= MAX_WIDGETS) return board
    // A copy always lands on the grid, whatever the original is (a tab, floating).
    const copy = cleanWidget({ ...withOpts(src, OFF_GRID), id: newId('w-', seed, widgetIds(board)), ...openSlot(board.widgets, src.w, src.h) }, types)
    return copy ? edited(board, settle([...board.widgets, copy])) : board
  })
}
// A widget's own settings (its title and its options). `patch.opts` keys set to undefined are removed.
export function setWidget(state, id, patch, types) {
  return onCurrent(state, board => {
    const src = board.widgets.find(w => w.id === id)
    if (!src || !isObj(patch)) return board
    const merged = { ...src }
    if ('title' in patch) merged.title = patch.title
    if (typeof patch.type === 'string' && Object.hasOwn(types || {}, patch.type)) merged.type = patch.type      // another widget of its kind (families.js)
    if (isObj(patch.opts)) {
      const opts = { ...(src.opts || {}) }
      for (const [k, v] of Object.entries(patch.opts)) { if (v === undefined) delete opts[k]; else opts[k] = v }
      merged.opts = opts
    }
    const next = cleanWidget(merged, types)
    if (!next || JSON.stringify(next) === JSON.stringify(src)) return board
    const list = board.widgets.map(w => (w.id === id ? next : w))
    // One that needs more room than it had pushes what is in its way down.
    return edited(board, next.w !== src.w || next.h !== src.h ? settle(list) : list)
  })
}
// After a drag or a resize the grid proposes boxes for every widget. They are taken only when the
// proposal still holds every one of this board's widgets (a box for anything else is ignored); each is then cleaned and the board settled, so
// a drop can never hide a widget, shrink one under its minimum or leave two overlapping.
export function acceptLayout(state, proposed, types) {
  return onCurrent(state, board => {
    if (!Array.isArray(proposed)) return board
    const next = board.widgets.filter(w => !isPlaced(w))
    for (const w of board.widgets.filter(isPlaced)) {
      const p = proposed.find(q => q && q.i === w.id)
      const c = p && cleanWidget({ ...w, x: p.x, y: p.y, w: p.w, h: p.h }, types)
      if (!c) return board
      next.push(c)
    }
    const settled = settle(next)
    const same = settled.every(s => { const o = board.widgets.find(w => w.id === s.id); return o.x === s.x && o.y === s.y && o.w === s.w && o.h === s.h })
    return same ? board : edited(board, settled)
  })
}
// Customize by keyboard. An arrow moves the widget one column or one row; Shift + an arrow makes it
// one column or row larger or smaller. Moving down or up trades places with what is in the way,
// which is what a drag does. The same state back means it cannot go that way.
export function nudgeWidget(state, id, dir, resize, types) {
  return onCurrent(state, board => {
    const src = board.widgets.find(w => w.id === id)
    if (!src || !isPlaced(src) || !['left', 'right', 'up', 'down'].includes(dir)) return board
    const def = defOf(types, src.type)
    const d = dir === 'right' || dir === 'down' ? 1 : -1
    const wide = dir === 'left' || dir === 'right'
    // `key` is where the widget sorts in reading order when the board settles: just ahead of what
    // it must stay in front of. `settle` then gives every widget a whole-number row.
    let box
    if (resize) {
      const size = (wide ? src.w : src.h) + d
      if (size < (wide ? def.minW : def.minH) || (wide && src.x + size > COLS) || (!wide && size > MAX_ROWS)) return board
      box = { ...(wide ? { ...src, w: size } : { ...src, h: size }), y: src.y - 0.5 }
    } else if (wide) {
      const x = src.x + d
      if (x < 0 || x + src.w > COLS) return board
      box = { ...src, x, y: src.y - 0.5 }
    } else {
      const shared = board.widgets.filter(w => w.id !== id && isPlaced(w) && w.x < src.x + src.w && src.x < w.x + w.w)
      const next = d > 0
        ? shared.filter(w => w.y >= src.y + src.h).sort((p, q) => p.y - q.y || p.x - q.x)[0]
        : shared.filter(w => w.y + w.h <= src.y).sort((p, q) => q.y - p.y || q.x - p.x)[0]
      if (!next) return board
      box = { ...src, y: next.y + (d > 0 ? 0.5 : -0.5) }
    }
    const out = settle([...board.widgets.filter(w => w.id !== id), box])
    const same = out.every(s => { const o = board.widgets.find(w => w.id === s.id); return o.x === s.x && o.y === s.y && o.w === s.w && o.h === s.h })
    return same ? board : edited(board, out)
  })
}

// ── actions on the list of boards ──
const boardIds = state => new Set(state.boards.map(b => b.id))
export function freeName(state, name) {
  const base = text(name, MAX_NAME)
  const taken = new Set(state.boards.map(b => b.name.toLowerCase()))
  if (!base || !taken.has(base.toLowerCase())) return base
  for (let n = 2; n < 100; n++) {
    const tail = ` (${n})`
    const next = base.slice(0, MAX_NAME - tail.length) + tail
    if (!taken.has(next.toLowerCase())) return next
  }
  return base
}
function appendBoard(state, board) {
  if (state.boards.length >= MAX_BOARDS || !board) return state
  // a part of the day another board already holds stays with that board
  const added = board.session && state.boards.some(b => b.session === board.session) ? withSession(board, null) : board
  return { ...state, boards: [...state.boards, added], boardId: added.id }
}
export function addBoard(state, name, seed) {
  const n = freeName(state, name)
  if (!n) return state
  return appendBoard(state, { id: newId('b-', seed, boardIds(state)), name: n, preset: null, changed: false, widgets: [] })
}
export function addPresetBoard(state, preset, seed, types) {
  if (!preset || !typeOk(preset.id)) return state
  const board = boardFromPreset(preset, newId('b-', seed, boardIds(state)), types)
  return appendBoard(state, { ...board, name: freeName(state, board.name) })
}
export function duplicateBoard(state, id, seed) {
  const src = state.boards.find(b => b.id === id)
  if (!src) return state
  return appendBoard(state, { ...src, id: newId('b-', seed, boardIds(state)), name: freeName(state, src.name), widgets: copyWidgets(src.widgets) })
}
// The board for a part of the trading day (or for none: `session` null). Giving a part to one board takes it
// from the board that had it.
export function setBoardSession(state, id, session) {
  const want = session == null ? null : sessionOf(session)
  const board = state.boards.find(b => b.id === id)
  if (!board || (session != null && !want) || (board.session || null) === want) return state
  return { ...state, boards: state.boards.map(b => (b.id === id ? withSession(b, want) : want && b.session === want ? withSession(b, null) : b)) }
}
export const sessionBoard = (state, session) => (sessionOf(session) && state.boards.find(b => b.session === session)) || null
export function renameBoard(state, id, name) {
  const n = text(name, MAX_NAME)
  if (!n) return state
  return withBoard(state, id, b => (b.name === n ? b : { ...b, name: n }))
}
// The last board is never deleted: a journal with no board has nothing to show.
export function deleteBoard(state, id) {
  const at = state.boards.findIndex(b => b.id === id)
  if (at < 0 || state.boards.length <= 1) return state
  const boards = state.boards.filter(b => b.id !== id)
  return { ...state, boards, boardId: state.boardId === id ? boards[Math.max(0, at - 1)].id : state.boardId }
}
export function moveBoard(state, id, to) {
  const from = state.boards.findIndex(b => b.id === id)
  const at = Math.max(0, Math.min(int(to), state.boards.length - 1))
  if (from < 0 || Number.isNaN(at) || from === at) return state
  const boards = [...state.boards]
  const [b] = boards.splice(from, 1)
  boards.splice(at, 0, b)
  return { ...state, boards }
}
// Back to the preset a board was made from. A board the member built from nothing has no preset
// to go back to and is left as it is.
export function resetBoard(state, id, presets, types) {
  return withBoard(state, id, b => {
    const preset = (presets || []).find(p => p.id === b.preset)
    if (!preset || !b.changed) return b
    return { ...boardFromPreset(preset, b.id, types), name: b.name }
  })
}
export const clearBoard = (state, id) => withBoard(state, id, b => (b.widgets.length ? edited(b, []) : b))

export const setSetting = (state, key, value) => setSettings(state, { [key]: value })
/** Several at once, as one change. `undefined` takes a setting away. */
export function setSettings(state, patch) {
  const next = { ...state.settings }
  for (const [key, value] of Object.entries(patch)) {
    if (!typeOk(key)) continue
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  const settings = cleanBag(next, MAX_SETTINGS) || {}
  return JSON.stringify(settings) === JSON.stringify(state.settings) ? state : { ...state, settings }
}

// ── the grid's arithmetic (JournalBoard.jsx draws with these) ──
export const GAP = 10
export const ROW_H = 44
export const heightOf = widgets => { const n = rowsOf(widgets); return n ? n * ROW_H + (n - 1) * GAP : 0 }

// The row height that makes `rows` rows fill `room` px, when that is a height a widget can still be read at; the
// ordinary row (and a page that scrolls) when it is not. Fractional on purpose (pages/charts/rowHeight.js).
export const FIT_MIN = 32
export const FIT_MAX = 72
/** `least`: the rows never go under it (a tablet's stay at the ordinary row, sized for a finger, and only grow). */
export function fitRowHeight(room, rows, gap = GAP, least = 0) {
  if (!(rows > 0) || !(room > 0)) return ROW_H
  const exact = (room - (rows - 1) * gap) / rows
  return exact < FIT_MIN ? ROW_H : Math.max(least, Math.min(FIT_MAX, exact))
}

/** Where a scrolling strip (the board tabs) must be scrolled so one item is wholly in view, with `pad` of the strip
 *  showing past it so the neighbour peeks in. Returns the strip's new scrollLeft: unchanged when the item already
 *  shows. Pure: the page reads the boxes, this decides. */
export function stripScroll(scrollLeft, stripWidth, itemLeft, itemWidth, pad = 24) {
  if (![scrollLeft, stripWidth, itemLeft, itemWidth].every(Number.isFinite) || stripWidth <= 0) return scrollLeft
  if (itemLeft - pad < scrollLeft) return Math.max(0, itemLeft - pad)
  if (itemLeft + itemWidth + pad > scrollLeft + stripWidth) return Math.max(0, itemLeft + itemWidth + pad - stripWidth)
  return scrollLeft
}

/** Which ends of a scrolling strip hide something: '' (all of it shows), 'left', 'right' or 'both'. */
export function stripMore(scrollLeft, clientWidth, scrollWidth) {
  const left = scrollLeft > 1
  const right = scrollLeft + clientWidth < scrollWidth - 1
  return left && right ? 'both' : left ? 'left' : right ? 'right' : ''
}
