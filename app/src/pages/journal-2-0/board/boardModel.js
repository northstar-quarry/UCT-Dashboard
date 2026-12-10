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

// Every widget settles upward until it rests on the top edge or on another widget, in reading
// order, so a board never holds an empty band. Two widgets a stored layout put on top of each other
// come apart here (the later one drops below), so a board that can be read can always be drawn.
export function settle(widgets) {
  const placed = []
  for (const w of inOrder(widgets)) {
    let y = 0
    for (const o of placed) {
      if (o.x < w.x + w.w && w.x < o.x + o.w) y = Math.max(y, o.y + o.h)
    }
    placed.push({ ...w, y })
  }
  return placed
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
  return settle(out)
}

export const rowsOf = widgets => widgets.reduce((n, w) => Math.max(n, w.y + w.h), 0)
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
function cleanBoard(b, types) {
  if (!isObj(b) || !idOk(b.id, 'b-')) return null
  const name = text(b.name, MAX_NAME)
  if (!name) return null
  return {
    id: b.id, name,
    preset: typeOk(b.preset) ? b.preset : null,
    changed: b.changed === true,
    widgets: cleanWidgets(b.widgets, types),
    ...(sessionOf(b.session) ? { session: b.session } : {}),
  }
}

// A preset as a board: `{ id, name, widgets: [{ type, x, y, w, h, title?, opts? }] }`.
export function boardFromPreset(preset, id, types) {
  const widgets = (preset.widgets || []).map((w, i) => ({ ...w, id: `w-${id.slice(2)}-${i + 1}`.slice(0, MAX_ID) }))
  return withSession({ id, name: text(preset.name, MAX_NAME) || 'Board', preset: preset.id, changed: false, widgets: cleanWidgets(widgets, types) }, sessionOf(preset.session))
}

// What a member with nothing stored opens on: one board for each starter preset.
export function freshState(presets, types) {
  const starters = (presets || []).filter(p => p.starter).slice(0, MAX_BOARDS)
  const use = starters.length ? starters : (presets || []).slice(0, 1)
  const boards = use.map(p => boardFromPreset(p, `b-${p.id}`.slice(0, MAX_ID), types))
  if (!boards.length) boards.push({ id: 'b-1', name: 'My board', preset: null, changed: false, widgets: [] })
  return { boardId: boards[0].id, boards, settings: {} }
}

// Whatever was stored (a string from the preferences, an object, garbage), as a state the page can
// draw. Never throws. Anything unreadable is the fresh state.
export function sanitize(raw, { presets = [], types = {} } = {}) {
  let v = raw
  if (typeof v === 'string') { try { v = JSON.parse(v) } catch { v = null } }
  if (!isObj(v) || !Array.isArray(v.boards)) return freshState(presets, types)
  const boards = []
  for (const b of v.boards) {
    if (boards.length >= MAX_BOARDS) break
    const c = cleanBoard(b, types)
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
      if (!widgets.some(o => overlaps(o, box))) return { x, y }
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
    return made ? edited(board, settle([...board.widgets, made])) : board
  })
}
export const removeWidget = (state, id) => onCurrent(state, board => (
  board.widgets.some(w => w.id === id) ? edited(board, settle(board.widgets.filter(w => w.id !== id))) : board))
export function duplicateWidget(state, id, seed, types) {
  return onCurrent(state, board => {
    const src = board.widgets.find(w => w.id === id)
    if (!src || board.widgets.length >= MAX_WIDGETS) return board
    const copy = cleanWidget({ ...src, id: newId('w-', seed, widgetIds(board)), ...openSlot(board.widgets, src.w, src.h) }, types)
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
    if (isObj(patch.opts)) {
      const opts = { ...(src.opts || {}) }
      for (const [k, v] of Object.entries(patch.opts)) { if (v === undefined) delete opts[k]; else opts[k] = v }
      merged.opts = opts
    }
    const next = cleanWidget(merged, types)
    if (!next || JSON.stringify(next) === JSON.stringify(src)) return board
    return edited(board, board.widgets.map(w => (w.id === id ? next : w)))
  })
}
// After a drag or a resize the grid proposes boxes for every widget. They are taken only when the
// proposal still holds every one of this board's widgets (a box for anything else is ignored); each is then cleaned and the board settled, so
// a drop can never hide a widget, shrink one under its minimum or leave two overlapping.
export function acceptLayout(state, proposed, types) {
  return onCurrent(state, board => {
    if (!Array.isArray(proposed)) return board
    const next = []
    for (const w of board.widgets) {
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
    if (!src || !['left', 'right', 'up', 'down'].includes(dir)) return board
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
      const shared = board.widgets.filter(w => w.id !== id && w.x < src.x + src.w && src.x < w.x + w.w)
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

export function setSetting(state, key, value) {
  if (!typeOk(key)) return state
  const next = { ...state.settings }
  if (value === undefined) delete next[key]
  else next[key] = value
  const settings = cleanBag(next, MAX_SETTINGS) || {}
  return JSON.stringify(settings) === JSON.stringify(state.settings) ? state : { ...state, settings }
}

// ── the grid's arithmetic (JournalBoard.jsx draws with these) ──
export const GAP = 10
export const ROW_H = 44
export const heightOf = widgets => { const n = rowsOf(widgets); return n ? n * ROW_H + (n - 1) * GAP : 0 }

/** Where a scrolling strip (the board tabs) must be scrolled so one item is wholly in view, with `pad` of the strip
 *  showing past it so the neighbour peeks in. Returns the strip's new scrollLeft: unchanged when the item already
 *  shows. Pure: the page reads the boxes, this decides. */
export function stripScroll(scrollLeft, stripWidth, itemLeft, itemWidth, pad = 24) {
  if (![scrollLeft, stripWidth, itemLeft, itemWidth].every(Number.isFinite) || stripWidth <= 0) return scrollLeft
  if (itemLeft - pad < scrollLeft) return Math.max(0, itemLeft - pad)
  if (itemLeft + itemWidth + pad > scrollLeft + stripWidth) return Math.max(0, itemLeft + itemWidth + pad - stripWidth)
  return scrollLeft
}
