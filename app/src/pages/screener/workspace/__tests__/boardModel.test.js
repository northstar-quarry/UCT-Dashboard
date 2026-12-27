import { describe, it, expect } from 'vitest'
import * as m from '../boardModel'
import { PRESETS, TABLET_PRESETS, redrawn } from '../presets'
import { TYPES, RESULTS, SCREENER_WIDGETS, MENU_TYPES, typeName } from '../widgetTypes'
import { WIDGET_REGISTRY } from '../../../../widgets/registry'
import { planPlacement } from '../../../charts/placement/place'

const CTX = { presets: PRESETS, types: TYPES }
const fresh = () => m.sanitize(null, CTX)
const cells = ws => ws.reduce((n, w) => n + w.w * w.h, 0)
const clear = ws => ws.every((a, i) => ws.every((b, j) => i === j || !m.overlaps(a, b)))
const one = (over = {}) => ({ id: 'w-1', type: RESULTS, x: 0, y: 0, w: 7, h: 12, color: 'A', ...over })
const boardOf = (widgets, over = {}) => ({ boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name: 'One', preset: null, changed: false, widgets, ...over }] })
const widgets = s => m.currentBoard(s).widgets

describe('the widget types', () => {
  it('never take a Charts type name, and every offered type has a size and a name', () => {
    for (const t of Object.keys(SCREENER_WIDGETS)) { expect(t.startsWith('screen')).toBe(true); expect(WIDGET_REGISTRY[t]).toBeUndefined() }
    for (const t of MENU_TYPES) { expect(TYPES[t]?.minW, t).toBeGreaterThan(0); expect(typeName(t), t).not.toBe('Widget') }
    expect(MENU_TYPES).toContain('chart')
    expect(MENU_TYPES).not.toContain('scanner')
    expect(new Set(MENU_TYPES).size).toBe(MENU_TYPES.length)
  })
})

describe('the presets', () => {
  it.each([...PRESETS, ...TABLET_PRESETS].map(p => [p.id, p]))('%s fills the board exactly, as written', (_id, p) => {
    const b = m.boardFromPreset(p, 'b-x', TYPES)
    expect(b.widgets.map(({ type, x, y, w, h }) => ({ type, x, y, w, h }))).toEqual(p.widgets.map(({ type, x, y, w, h }) => ({ type, x, y, w, h })))
    expect(cells(b.widgets)).toBe(m.COLS * m.ROWS)
    expect(clear(b.widgets)).toBe(true)
  })
})

describe('reading a stored workspace', () => {
  it.each([null, '', '{', '[]', 7, '{"boards":[]}', '{"boards":[{"id":"x"}]}'])('opens the starters when nothing usable is stored: %s', raw => {
    expect(m.sanitize(raw, CTX)).toEqual(fresh())
    expect(fresh().boards.map(b => b.name)).toEqual(PRESETS.filter(p => p.starter).map(p => p.name))
  })
  it('reads back exactly what it wrote, tabs, colours and a nested screen included', () => {
    const spec = { filters: [{ key: 'price', op: 'gte', min: 10 }], logic: { all: [{ any: [{ key: 'sector', op: 'in', values: ['Technology'] }] }] }, sort: { key: 'price', dir: 'desc' } }
    const s = boardOf([
      one({ opts: { spec, rows: 'two' }, title: 'Leaders' }),
      { ...one({ id: 'w-2', type: 'chart', x: 7, w: 17, color: 'N' }), wtabs: [{ id: 't1', type: 'news', color: 'B', opts: { a: 1 }, name: 'News' }], activeWtab: 1, wtabOrder: ['t1', '__main__'] },
    ])
    expect(m.sanitize(m.serialize(s, CTX), CTX)).toEqual(s)
  })
  it('keeps a widget whose type it does not know', () => {
    const s = m.sanitize(boardOf([one({ type: 'from-a-newer-build' })]), CTX)
    expect(widgets(s)[0].type).toBe('from-a-newer-build')
  })
  it('pulls a widget inside the board and up to its smallest size', () => {
    const [w] = widgets(m.sanitize(boardOf([one({ x: 90, y: -4, w: 1, h: 99 })]), CTX))
    expect(w).toMatchObject({ x: 20, y: 0, w: 4, h: 20 })
  })
  it('separates widgets stored on top of each other, losing none', () => {
    const ws = widgets(m.sanitize(boardOf([one(), one({ id: 'w-2' }), one({ id: 'w-3', type: 'chart' })]), CTX))
    expect(ws).toHaveLength(3)
    expect(clear(ws)).toBe(true)
  })
  it('leaves out an option it cannot store whole, and never shortens one', () => {
    const list = Array.from({ length: m.MAX_LIST + 1 }, (_, i) => i)
    const [w] = widgets(m.sanitize(boardOf([one({ opts: { ok: 1, fn: () => 1, nan: NaN, long: 'x'.repeat(m.MAX_TEXT + 1), list, holed: [1, () => 1] } })]), CTX))
    expect(w.opts).toEqual({ ok: 1 })
  })
  it('will not write a state over the size the server stores', () => {
    const big = Array.from({ length: 80 }, () => 'x'.repeat(m.MAX_TEXT))
    expect(m.serialize(boardOf([one({ opts: { big } })]), CTX)).toBeNull()
    expect(m.serialize(boardOf([one({ opts: { big: big.slice(0, 5) } })]), CTX)).toBeTypeOf('string')
  })
})

describe('adding a widget', () => {
  // How many of one type a board takes, one after another. Each add is either placed clear of the rest and
  // no smaller than its minimum, or refused with the board untouched.
  const fill = type => {
    let s = boardOf([])
    for (;;) {
      const n = widgets(s).length
      const next = m.addWidget(s, type, `s${n}`, TYPES)
      if (next === s) return s
      expect(widgets(next)).toHaveLength(n + 1)
      expect(clear(widgets(next))).toBe(true)
      for (const w of widgets(next)) { expect(w.w).toBeGreaterThanOrEqual(TYPES[type].minW); expect(w.h).toBeGreaterThanOrEqual(TYPES[type].minH) }
      s = next
    }
  }
  it('takes a dozen Results widgets, each with an id of its own', () => {
    const ws = widgets(fill(RESULTS))
    expect(ws.length).toBeGreaterThanOrEqual(12)
    expect(new Set(ws.map(w => w.id)).size).toBe(ws.length)
  })
  it('stops at the Charts limit even when there is room for more', () => {
    const s = fill('news')
    expect(widgets(s)).toHaveLength(m.MAX_WIDGETS)
    expect(m.roomFor(widgets(s), 'news', TYPES)).not.toBeNull()
  })
  it.each(MENU_TYPES)('%s: every add lands clear and at a usable size, or is refused', type => {
    expect(widgets(fill(type)).length).toBeGreaterThanOrEqual(4)
  })
  it.each(['chart', 'news', 'watchlist'])('a %s lands exactly where the Charts board would put it', type => {
    const base = [{ id: 'w-1', type: 'chart', x: 0, y: 0, w: 17, h: 20, color: 'A' }, { id: 'w-2', type: 'watchlist', x: 17, y: 0, w: 7, h: 20, color: 'A' }]
    for (const on of [base, base.slice(0, 1)]) {
      const plan = planPlacement(on, type)
      const after = widgets(m.addWidget(boardOf(on), type, 'n', TYPES))
      expect(after.at(-1)).toMatchObject(plan.place)
      for (const r of plan.mutations) expect(after.find(w => w.id === r.id)).toMatchObject(r)
    }
  })
  it('takes its room from one widget on a full board and moves nothing else', () => {
    const before = fresh()
    const after = widgets(m.addWidget(before, 'news', 'n', TYPES))
    expect(clear(after)).toBe(true)
    expect(after.slice(0, -1).filter((w, i) => JSON.stringify(w) !== JSON.stringify(widgets(before)[i]))).toHaveLength(1)
    expect(cells(after)).toBe(m.COLS * m.ROWS)
  })
  it('is refused when nothing can make room, never stacked', () => {
    const full = boardOf(Array.from({ length: 2 }, (_, i) => one({ id: `w-${i + 1}`, type: 'big', x: i * 12, w: 12, h: 20 })))
    const types = { big: { w: 12, h: 20, minW: 12, minH: 20 } }
    expect(m.addWidget(full, 'big', 'n', types)).toBe(full)
  })
})

describe('a ranking docked beside the widest widget', () => {
  const SIZE = { big: { w: 12, h: 10, minW: 6, minH: 4 }, long: { w: 6, h: 12, minW: 3, minH: 5 } }
  const at = (id, x, w, h = 20) => ({ id, type: 'big', x, y: 0, w, h })
  it('takes its left side, as tall as it is, and nothing else moves', () => {
    expect(m.roomBeside([at('a', 0, 8), at('b', 8, 16)], 'long', SIZE)).toEqual({ box: { x: 8, y: 0, w: 6, h: 20 }, resize: [{ id: 'b', x: 14, y: 0, w: 10, h: 20 }] })
  })
  it('is refused where that widget would get too narrow, or is too short for it, and on an empty board', () => {
    expect(m.roomBeside([at('a', 0, 8)], 'long', SIZE)).toBeNull()
    expect(m.roomBeside([at('a', 0, 16, 4)], 'long', SIZE)).toBeNull()
    expect(m.roomBeside([], 'long', SIZE)).toBeNull()
  })
})

describe('a widget in the tabs of another', () => {
  const tab = (id, type, over = {}) => ({ id, type, color: 'A', opts: {}, ...over })
  const pair = (a = {}, b = {}) => boardOf([one({ id: 'w-1', w: 10, ...a }), one({ id: 'w-2', x: 12, w: 10, ...b })])
  it('is its last tab, in front, with its colour, its options and its own tabs behind it', () => {
    const s = m.tabInto(pair({ color: 'C', opts: { rows: 'table' }, mainTabName: 'Leaders', wtabs: [tab('t-9', 'news', { name: 'Headlines' })], activeWtab: 1 }, { wtabs: [tab('t-1', 'chart')] }), 'w-1', 'w-2', 'c')
    const [host] = widgets(s)
    expect(widgets(s)).toHaveLength(1)
    expect(host.wtabs.map(t => [t.type, t.color, t.name])).toEqual([['chart', 'A', undefined], [RESULTS, 'C', 'Leaders'], ['news', 'A', 'Headlines']])
    expect(host.wtabs[1].opts).toEqual({ rows: 'table' })
    expect(host.activeWtab).toBe(3) // the tab that was in front still is
    expect(new Set(host.wtabs.map(t => t.id)).size).toBe(3)
    expect(m.sanitize(m.serialize(s, { types: TYPES }), { types: TYPES }).boards[0].widgets).toEqual(widgets(s))
  })
  it('stays where it is when it is asked into itself, into nothing, or past the most tabs a widget holds', () => {
    const many = Array.from({ length: m.MAX_TABS }, (_, i) => tab(`t-${i}`, 'news'))
    for (const [s, into] of [[pair(), 'w-1'], [pair(), 'w-7'], [pair({}, { wtabs: many }), 'w-2']]) expect(m.tabInto(s, 'w-1', into, 'c')).toBe(s)
  })
  it('gets a place of its own again, and the tab is gone', () => {
    const s = m.untab(pair({}, { x: 10, wtabs: [tab('t-1', 'news', { color: 'B', opts: { a: 1 } })], activeWtab: 1 }), 'w-2', 't-1', 'c', TYPES)
    const [, host, made] = widgets(s)
    expect([host.wtabs, host.activeWtab]).toEqual([undefined, undefined])
    expect([made.type, made.color, made.opts]).toEqual(['news', 'B', { a: 1 }])
    expect(clear(widgets(s))).toBe(true)
  })
  it('is never lost: with no room on the board the tab stays', () => {
    const types = { big: { w: 24, h: 20, minW: 24, minH: 20 } }
    const s = boardOf([one({ type: 'big', w: 24, h: 20, wtabs: [tab('t-1', 'big')] })])
    expect(m.untab(s, 'w-1', 't-1', 'c', types)).toBe(s)
  })
})

describe('changing a board', () => {
  it('closing a widget moves nothing else', () => {
    const s = fresh()
    const [first, ...rest] = widgets(s)
    expect(widgets(m.removeWidget(s, first.id))).toEqual(rest)
  })
  it('a drop keeps the dropped box, re-tiles the rest and loses nothing', () => {
    const s = fresh()
    const results = widgets(s).find(w => w.type === RESULTS)
    const next = widgets(m.dropWidget(s, results.id, { x: 0, y: 0, w: 7, h: 12 }, TYPES))
    expect(next.find(w => w.id === results.id)).toMatchObject({ x: 0, y: 0, w: 7, h: 12 })
    expect(next).toHaveLength(3)
    expect(clear(next)).toBe(true)
    for (const w of next) { expect(w.w).toBeGreaterThanOrEqual(TYPES[w.type].minW); expect(w.h).toBeGreaterThanOrEqual(TYPES[w.type].minH) }
  })
  it('a frame handing a widget back never moves it', () => {
    const s = boardOf([one()])
    const [w] = widgets(m.replaceWidget(s, 'w-1', { ...one(), id: 'w-9', x: 9, w: 9, color: 'C' }, TYPES))
    expect(w).toEqual(one({ color: 'C' }))
    expect(m.replaceWidget(s, 'w-1', one(), TYPES)).toBe(s)
  })
  it('takes a finished resize only when every widget still fits', () => {
    const s = boardOf([one(), one({ id: 'w-2', x: 7, w: 17 })])
    const ok = m.acceptBoxes(s, [{ id: 'w-1', x: 0, y: 0, w: 9, h: 12 }, { id: 'w-2', x: 9, y: 0, w: 15, h: 12 }], TYPES)
    expect(widgets(ok).map(w => w.w)).toEqual([9, 15])
    for (const bad of [[{ id: 'w-1', x: 0, y: 0, w: 9, h: 12 }], [{ id: 'w-1', x: 0, y: 0, w: 9, h: 12 }, { id: 'w-2', x: 7, y: 0, w: 17, h: 12 }], [{ id: 'w-1', x: 0, y: 0, w: 2, h: 12 }, { id: 'w-2', x: 7, y: 0, w: 17, h: 12 }]]) expect(m.acceptBoxes(s, bad, TYPES)).toBe(s)
  })
  it('tidy grows widgets into empty space and overlaps nothing', () => {
    const s = m.tidyBoard(boardOf([one(), one({ id: 'w-2', x: 9, w: 7 })]))
    expect(clear(widgets(s))).toBe(true)
    expect(cells(widgets(s))).toBe(m.COLS * m.ROWS)
    expect(m.tidyBoard(s)).toBe(s)
  })
  it('goes back to its preset, keeping its name', () => {
    let s = m.renameBoard(fresh(), fresh().boardId, 'Mine')
    expect(m.resetBoard(s, s.boardId, PRESETS, TYPES)).toBe(s)
    s = m.removeWidget(s, widgets(s)[0].id)
    expect(m.currentBoard(m.resetBoard(s, s.boardId, PRESETS, TYPES))).toEqual({ ...fresh().boards[0], name: 'Mine' })
  })
})

describe('the list of boards', () => {
  it('adds, names apart, copies, moves and deletes, and never deletes the last', () => {
    let s = m.addBoard(boardOf([one()]), 'one', 'n1')
    expect(s.boards.map(b => b.name)).toEqual(['One', 'one (2)'])
    expect(s.boardId).toBe('b-n1')
    s = m.duplicateBoard(s, 'b-1', 'n2')
    expect(m.currentBoard(s)).toMatchObject({ name: 'One (3)', widgets: [one()] })
    s = m.moveBoard(s, 'b-n2', 0)
    expect(s.boards.map(b => b.id)).toEqual(['b-n2', 'b-1', 'b-n1'])
    s = m.deleteBoard(s, 'b-n2')
    expect(s.boardId).toBe('b-1')
    s = m.deleteBoard(s, 'b-n1')
    expect(m.deleteBoard(s, 'b-1')).toBe(s)
  })
  it('a deleted board can be brought back under a free name, as it was', () => {
    let s = m.addBoard(boardOf([one()]), 'Two', 'n1')
    s = m.deleteBoard(s, 'b-1', 5)
    expect(m.deletedBoards(s).map(d => [d.at, d.board.name])).toEqual([[5, 'One']])
    s = m.renameBoard(s, 'b-n1', 'One')
    const back = m.restoreBoard(m.sanitize(m.serialize(s, CTX), CTX), 'b-1', TYPES) // through a save and a reload
    expect(m.currentBoard(back)).toMatchObject({ id: 'b-1', name: 'One (2)', widgets: [one()] })
    expect(m.deletedBoards(back)).toEqual([])
    expect(m.restoreBoard(back, 'b-1', TYPES)).toBe(back)
  })
  it('keeps the last ten, never an empty board, and not one that Undo put back', () => {
    let s = boardOf([one()])
    for (let i = 0; i < 12; i++) s = m.deleteBoard(m.duplicateBoard(s, 'b-1', `n${i}`), `b-n${i}`, i)
    expect(m.deletedBoards(s).map(d => d.at)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2])
    expect(m.deletedBoards(m.deleteBoard(m.addBoard(boardOf([one()]), 'Empty', 'e'), 'b-e'))).toEqual([])
    const before = m.duplicateBoard(boardOf([one()]), 'b-1', 'n')
    expect(m.deletedBoards(m.undoTo(before, m.deleteBoard(before, 'b-n')))).toEqual([])
  })
  it('deleted boards go before the boards in use when both no longer fit', () => {
    const heavy = id => ({ id, name: id, preset: null, changed: true, widgets: [{ ...one(), opts: { a: Array.from({ length: 40 }, () => 'x'.repeat(m.MAX_TEXT)) } }] })
    const s = m.deleteBoard({ boardId: 'b-1', boards: [heavy('b-1'), heavy('b-2')], settings: {} }, 'b-2')
    const kept = m.sanitize(m.serialize(s, CTX), CTX)
    expect([kept.boards.map(b => b.id), m.deletedBoards(kept)]).toEqual([['b-1'], []])
  })
  it('stops at the limit', () => {
    let s = boardOf([])
    for (let i = 0; i < m.MAX_BOARDS + 3; i++) s = m.addBoard(s, 'x', `n${i}`)
    expect(s.boards).toHaveLength(m.MAX_BOARDS)
    expect(new Set(s.boards.map(b => b.name)).size).toBe(m.MAX_BOARDS)
  })
  it('an edit touches the open board only', () => {
    const s = m.addPresetBoard(fresh(), PRESETS[2], 'n', TYPES)
    const t = m.removeWidget(s, widgets(s)[0].id)
    expect(t.boards.slice(0, -1)).toEqual(s.boards.slice(0, -1))
    expect(t.boards.at(-1).changed).toBe(true)
  })
})

describe('boards handed in whole (UCT Agent)', () => {
  const two = () => ({ boardId: 'b-1', settings: { theme: { id: 'x', name: 'X' } }, boards: [
    { id: 'b-1', name: 'One', preset: null, changed: false, widgets: [one({ opts: { spec: { filters: [1] } } }), one({ id: 'w-2', type: 'chart', x: 7, w: 17, opts: { tf: 'D' } })] },
    { id: 'b-2', name: 'Two', preset: null, changed: false, widgets: [] }] })
  const take = (state, change) => m.takeBoards(state, { moved: {}, ...change }, TYPES, 5)
  it('a board is put in place of the one it was, the rest and the settings stay, and what a widget wrote since is kept', () => {
    const state = two(), planned = { ...state.boards[0], name: 'New', widgets: [{ ...state.boards[0].widgets[0], w: 10 }] }
    const since = m.setWidget(state, 'w-1', { opts: { spec: { filters: [2] } } }, TYPES)
    const next = take(since, { open: 'b-1', set: { 'b-1': planned } })
    expect(next.boards[0]).toMatchObject({ name: 'New', widgets: [{ id: 'w-1', w: 10, opts: { spec: { filters: [2] } } }] })
    expect(next.boards[1]).toBe(since.boards[1])
    expect(next.settings).toBe(since.settings)
  })
  it('a widget that went into tabs brings what it wrote since, and out of them again', () => {
    const state = two(), host = state.boards[0].widgets[1]
    const tabbed = { ...state.boards[0], widgets: [{ ...host, activeWtab: 1, wtabs: [{ id: 't-1', type: RESULTS, color: 'A', opts: { spec: { filters: [1] } } }] }] }
    const since = m.setWidget(state, 'w-1', { opts: { spec: { filters: [2] } } }, TYPES)
    const inTabs = take(since, { open: 'b-1', set: { 'b-1': tabbed }, moved: { 'w-2:t-1': 'w-1' } })
    expect(inTabs.boards[0].widgets[0]).toMatchObject({ id: 'w-2', opts: { tf: 'D' }, wtabs: [{ id: 't-1', opts: { spec: { filters: [2] } } }] })
    const back = take(inTabs, { open: 'b-1', set: { 'b-1': state.boards[0] }, moved: { 'w-1': 'w-2:t-1' } })
    expect(back.boards[0].widgets.map(w => [w.id, w.opts])).toEqual([['w-1', { spec: { filters: [2] } }], ['w-2', { tf: 'D' }]])
  })
  it('a new one is added at the end and opened; null takes one away, to be had back from the menu', () => {
    const made = { id: 'b-3', name: 'Three', preset: null, changed: true, widgets: [one()] }
    const next = take(two(), { open: 'b-3', set: { 'b-3': made } })
    expect([next.boardId, next.boards.map(b => b.id)]).toEqual(['b-3', ['b-1', 'b-2', 'b-3']])
    const gone = take(next, { open: 'b-1', set: { 'b-3': null } })
    expect([gone.boardId, gone.boards.map(b => b.id)]).toEqual(['b-1', ['b-1', 'b-2']])
    expect(m.deletedBoards(gone).map(d => [d.at, d.board.id])).toEqual([[5, 'b-3']])
  })
  it('never more boards than fit, and never two widgets of one id', () => {
    const full = { boardId: 'b-1', settings: {}, boards: Array.from({ length: m.MAX_BOARDS }, (_, i) => ({ id: `b-${i + 1}`, name: `${i}`, preset: null, changed: false, widgets: [] })) }
    expect(take(full, { open: 'b-new', set: { 'b-new': { id: 'b-new', name: 'More', widgets: [] } } })).toBe(full)
    const odd = take(two(), { open: 'b-1', set: { 'b-1': { id: 'b-1', name: 'One', widgets: [one(), one({ x: 7 })] } } })
    expect(odd.boards[0].widgets.map(w => w.id)).toEqual(['w-1'])
  })
})

describe('a ready-made board that was rearranged since', () => {
  const OLD = { inside: [[0, 0, 6, 20], [6, 0, 18, 4], [6, 4, 8, 8], [14, 4, 10, 8], [6, 12, 8, 8], [14, 12, 10, 8]], board: [[0, 0, 17, 20], [17, 0, 7, 12], [17, 12, 7, 8]] }
  const at = b => b.widgets.map(({ x, y, w, h }) => [x, y, w, h])
  const stored = (id, changed) => ({ id, name: id, preset: id, changed, widgets: PRESETS.find(p => p.id === id).widgets.map((w, i) => ({ ...w, id: `w-${i + 1}`, x: OLD[id][i][0], y: OLD[id][i][1], w: OLD[id][i][2], h: OLD[id][i][3] })) })
  it.each(Object.keys(OLD))('%s: a member who never touched it is on the new arrangement, one who did keeps theirs', id => {
    expect(OLD[id]).not.toEqual(at(PRESETS.find(p => p.id === id))) // CONTROL: it has moved
    expect(at(redrawn(stored(id, false)))).toEqual(at(PRESETS.find(p => p.id === id)))
    expect(at(redrawn(stored(id, true)))).toEqual(OLD[id])
  })
})
