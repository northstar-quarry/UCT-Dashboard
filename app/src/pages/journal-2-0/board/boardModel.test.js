import { describe, expect, it } from 'vitest'
import * as m from './boardModel'

const TYPES = { stat: { minW: 2, minH: 2, w: 3, h: 2 }, chart: { minW: 4, minH: 4, w: 6, h: 5 }, table: { minW: 6, minH: 4, w: 12, h: 6 } }
const W = (id, type, x, y, w, h, more = {}) => ({ id: `w-${id}`, type, x, y, w, h, ...more })
const PRESETS = [
  { id: 'overview', name: 'Overview', starter: true, widgets: [{ type: 'stat', x: 0, y: 0, w: 3, h: 2 }, { type: 'stat', x: 3, y: 0, w: 3, h: 2 }, { type: 'chart', x: 0, y: 2, w: 12, h: 5 }] },
  { id: 'risk', name: 'Risk', widgets: [{ type: 'chart', x: 0, y: 0, w: 6, h: 5 }] },
]
const CTX = { presets: PRESETS, types: TYPES }
const fresh = () => m.sanitize(null, CTX)
const noOverlap = ws => ws.every((a, i) => ws.every((b, j) => i >= j || !m.overlaps(a, b)))
const box = (state, id) => { const w = m.currentBoard(state).widgets.find(x => x.id === `w-${id}`); return w && [w.x, w.y, w.w, w.h] }

describe('reading what was stored', () => {
  it('opens a member with nothing stored on the starter presets', () => {
    const s = fresh()
    expect(s.boards.map(b => b.name)).toEqual(['Overview'])
    expect(s.boardId).toBe('b-overview')
    expect(s.boards[0].widgets).toHaveLength(3)
    expect(s.boards[0]).toMatchObject({ preset: 'overview', changed: false })
  })
  it.each([[undefined], ['not json'], ['[]'], [{ boards: 'x' }], [{ boards: [] }], [42]])('treats %j as nothing stored', raw => {
    expect(m.sanitize(raw, CTX)).toEqual(fresh())
  })
  it('round-trips through what it writes', () => {
    let s = m.addBoard(fresh(), 'Mine', 'a')
    s = m.addWidget(s, 'chart', 'x1', TYPES, { title: 'Equity', opts: { range: 'last_30d', sides: ['Long'], smooth: true, n: 5 } })
    s = m.setSetting(s, 'minSample', 5)
    const back = m.sanitize(m.serialize(s, CTX), CTX)
    expect(back).toEqual(s)
    expect(JSON.parse(m.serialize(s, CTX)).v).toBe(m.VERSION)
  })
  it('keeps a widget whose type this build does not know', () => {
    const s = m.sanitize({ boardId: 'b-1', boards: [{ id: 'b-1', name: 'A', widgets: [W(1, 'from-the-future', 0, 0, 5, 4, { opts: { k: 'v' } })] }] }, CTX)
    expect(s.boards[0].widgets).toEqual([W(1, 'from-the-future', 0, 0, 5, 4, { opts: { k: 'v' } })])
  })
  it('makes each stored widget drawable and drops what cannot be one', () => {
    const s = m.sanitize({ boards: [{ id: 'b-1', name: ' A ', widgets: [
      W(1, 'stat', -4, 0, 1, 1), W(2, 'chart', 9, 0, 30, 5.4), W(1, 'stat', 0, 0, 3, 2), { id: 'nope', type: 'stat', x: 0, y: 0, w: 3, h: 2 },
      W(3, 'stat', 'a', 0, 3, 2), W(4, 'bad type!', 0, 0, 3, 2), null,
    ] }] }, CTX)
    const ws = s.boards[0].widgets
    expect(ws.map(w => w.id)).toEqual(['w-1', 'w-2'])
    expect(ws[0]).toMatchObject({ x: 0, w: 2, h: 2 })
    expect(ws[1]).toMatchObject({ x: 0, w: 12, h: 5 })
    expect(s.boards[0].name).toBe('A')
    expect(noOverlap(ws)).toBe(true)
  })
  it('pulls apart widgets a stored layout put on top of each other, and closes empty bands', () => {
    const ws = m.cleanWidgets([W(1, 'chart', 0, 10, 6, 5), W(2, 'chart', 3, 10, 6, 5), W(3, 'stat', 9, 40, 3, 2)], TYPES)
    expect(noOverlap(ws)).toBe(true)
    expect(ws.find(w => w.id === 'w-1').y).toBe(0)
    expect(ws.find(w => w.id === 'w-2').y).toBe(5)
    expect(ws.find(w => w.id === 'w-3').y).toBe(0)
  })
  it('holds the limits it promises the server', () => {
    const many = Array.from({ length: 60 }, (_, i) => W(i, 'stat', (i % 4) * 3, i, 3, 2))
    const boards = Array.from({ length: 40 }, (_, i) => ({ id: `b-${i}`, name: `B${i}`, widgets: many }))
    const s = m.sanitize({ boards, settings: Object.fromEntries(Array.from({ length: 90 }, (_, i) => [`k${i}`, i])) }, CTX)
    expect(s.boards).toHaveLength(m.MAX_BOARDS)
    expect(s.boards[0].widgets).toHaveLength(m.MAX_WIDGETS)
    expect(Object.keys(s.settings)).toHaveLength(m.MAX_SETTINGS)
    expect(m.serialize(s, CTX).length).toBeLessThan(m.MAX_BYTES)
  })
  it('keeps only flat values in a widget\'s options', () => {
    expect(m.cleanBag({ a: 'x'.repeat(500), b: NaN, c: { deep: 1 }, d: [1, 'two', {}, null], e: null, f: false, 'bad key': 1, g: () => 1 }))
      .toEqual({ a: 'x'.repeat(m.MAX_OPT_TEXT), d: [1, 'two'], e: null, f: false })
    expect(m.cleanBag({})).toBeNull()
  })
})

describe('widgets on the open board', () => {
  it('adds a widget into the first gap that fits, else under everything', () => {
    let s = m.addWidget(fresh(), 'stat', 'n1', TYPES)
    expect(box(s, 'n1')).toEqual([6, 0, 3, 2])
    s = m.addWidget(s, 'chart', 'n2', TYPES)
    expect(box(s, 'n2')).toEqual([0, 7, 6, 5])
    expect(m.currentBoard(s).changed).toBe(true)
    expect(noOverlap(m.currentBoard(s).widgets)).toBe(true)
  })
  it('gives two widgets added with one seed different ids', () => {
    let s = m.addWidget(fresh(), 'stat', 't', TYPES)
    s = m.addWidget(s, 'stat', 't', TYPES)
    const ids = m.currentBoard(s).widgets.map(w => w.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
  it('refuses the forty-first widget', () => {
    let s = m.addBoard(fresh(), 'Full', 'f')
    for (let i = 0; i < m.MAX_WIDGETS; i++) s = m.addWidget(s, 'stat', `i${i}`, TYPES)
    expect(m.currentBoard(s).widgets).toHaveLength(m.MAX_WIDGETS)
    expect(m.addWidget(s, 'stat', 'over', TYPES)).toBe(s)
    expect(m.duplicateWidget(s, 'w-i0', 'dup', TYPES)).toBe(s)
  })
  it('removes a widget and lets the ones under it rise', () => {
    const s0 = fresh()
    const top = s0.boards[0].widgets[0].id
    const s = m.removeWidget(m.removeWidget(s0, top), s0.boards[0].widgets[1].id)
    expect(m.currentBoard(s).widgets).toHaveLength(1)
    expect(m.currentBoard(s).widgets[0].y).toBe(0)
    expect(m.removeWidget(s, 'w-missing')).toBe(s)
  })
  it('lets a board be emptied', () => {
    let s = fresh()
    for (const w of s.boards[0].widgets) s = m.removeWidget(s, w.id)
    expect(m.currentBoard(s).widgets).toEqual([])
    expect(m.sanitize(m.serialize(s, CTX), CTX).boards[0].widgets).toEqual([])
  })
  it('duplicates a widget with its settings', () => {
    let s = m.addWidget(fresh(), 'stat', 'a', TYPES, { title: 'Win rate', opts: { range: 'ytd' } })
    s = m.duplicateWidget(s, 'w-a', 'b', TYPES)
    const copy = m.currentBoard(s).widgets.find(w => w.id === 'w-b')
    expect(copy).toMatchObject({ type: 'stat', title: 'Win rate', opts: { range: 'ytd' } })
    s = m.setWidget(s, 'w-b', { opts: { range: 'last_7d' } }, TYPES)
    expect(m.currentBoard(s).widgets.find(w => w.id === 'w-a').opts.range).toBe('ytd')
  })
  it('sets and clears a widget\'s title and options', () => {
    let s = m.addWidget(fresh(), 'stat', 'a', TYPES, { opts: { range: 'ytd', side: 'Long' } })
    s = m.setWidget(s, 'w-a', { title: '  My number ', opts: { range: 'last_7d', side: undefined } }, TYPES)
    expect(m.currentBoard(s).widgets.find(w => w.id === 'w-a')).toMatchObject({ title: 'My number', opts: { range: 'last_7d' } })
    expect(m.setWidget(s, 'w-a', { title: 'My number' }, TYPES)).toBe(s)
    s = m.setWidget(s, 'w-a', { title: '', opts: { range: undefined } }, TYPES)
    const w = m.currentBoard(s).widgets.find(x => x.id === 'w-a')
    expect('title' in w || 'opts' in w).toBe(false)
  })
})

describe('a widget turned into another of its kind', () => {
  const KINDS = { small: { w: 3, h: 2, minW: 2, minH: 2 }, tall: { w: 4, h: 4, minW: 3, minH: 4 } }
  const board = () => ({ ...fresh(), boards: [{ ...fresh().boards[0], widgets: [
    { id: 'w-a', type: 'small', x: 0, y: 0, w: 2, h: 2, title: 'Mine', opts: { range: 'ytd' } }, { id: 'w-b', type: 'small', x: 0, y: 2, w: 3, h: 2 }] }] })
  const at = (s, id) => m.currentBoard(s).widgets.find(w => w.id === id)
  it('keeps its place, its name and its settings, and has the room it needs', () => {
    const s = m.setWidget(board(), 'w-a', { type: 'tall' }, KINDS)
    expect(at(s, 'w-a')).toEqual({ id: 'w-a', type: 'tall', x: 0, y: 0, w: 3, h: 4, title: 'Mine', opts: { range: 'ytd' } })
    expect(at(s, 'w-b')).toMatchObject({ x: 0, y: 4 })                     // what it grew over stands under it
  })
  it('is only ever turned into a widget there is', () => {
    const s = board()
    expect(m.setWidget(s, 'w-a', { type: 'from-the-future' }, KINDS)).toBe(s)
    expect(m.setWidget(s, 'w-a', { type: 'constructor' }, KINDS)).toBe(s)
  })
})

describe('a drag or a resize', () => {
  const start = () => m.sanitize({ boards: [{ id: 'b-1', name: 'A', widgets: [W(1, 'chart', 0, 0, 6, 5), W(2, 'chart', 6, 0, 6, 5), W(3, 'table', 0, 5, 12, 6)] }] }, CTX)
  const items = s => m.currentBoard(s).widgets.map(w => ({ i: w.id, x: w.x, y: w.y, w: w.w, h: w.h }))
  it('takes a proposal that holds every widget, and settles it', () => {
    const s0 = start()
    const p = items(s0).map(i => (i.i === 'w-3' ? { ...i, y: 0 } : { ...i, y: i.y + 6 }))
    const s = m.acceptLayout(s0, p, TYPES)
    expect(box(s, 3)).toEqual([0, 0, 12, 6])
    expect(box(s, 1)).toEqual([0, 6, 6, 5])
    expect(m.currentBoard(s).changed).toBe(true)
  })
  it('never lets a resize go under the minimum or a drop leave an overlap', () => {
    const s0 = start()
    const s = m.acceptLayout(s0, items(s0).map(i => (i.i === 'w-1' ? { ...i, w: 1, h: 1, x: 8 } : i)), TYPES)
    const ws = m.currentBoard(s).widgets
    expect(ws.find(w => w.id === 'w-1')).toMatchObject({ w: 4, h: 4 })
    expect(noOverlap(ws)).toBe(true)
  })
  it('refuses a proposal that lost, gained or mangled a widget', () => {
    const s0 = start()
    expect(m.acceptLayout(s0, items(s0).slice(1), TYPES)).toBe(s0)
    expect(m.acceptLayout(s0, [...items(s0), { i: 'w-9', x: 0, y: 0, w: 3, h: 2 }], TYPES)).toBe(s0)
    expect(m.acceptLayout(s0, items(s0).map(i => (i.i === 'w-2' ? { ...i, x: NaN } : i)), TYPES)).toBe(s0)
    expect(m.acceptLayout(s0, items(s0), TYPES)).toBe(s0)
  })
})

describe('Customize by keyboard', () => {
  const start = () => m.sanitize({ boards: [{ id: 'b-1', name: 'A', widgets: [W(1, 'stat', 0, 0, 3, 2), W(2, 'stat', 3, 0, 3, 2), W(3, 'chart', 0, 2, 6, 5), W(4, 'stat', 0, 7, 3, 2)] }] }, CTX)
  it('moves a widget down past the one under it, and back up', () => {
    const s = m.nudgeWidget(start(), 'w-1', 'down', false, TYPES)
    expect(box(s, 3)).toEqual([0, 2, 6, 5])
    expect(box(s, 1)).toEqual([0, 7, 3, 2])
    expect(box(s, 4)).toEqual([0, 9, 3, 2])
    expect(noOverlap(m.currentBoard(s).widgets)).toBe(true)
    const back = m.nudgeWidget(s, 'w-1', 'up', false, TYPES)
    expect(box(back, 1)).toEqual([0, 0, 3, 2])
    expect(box(back, 3)).toEqual([0, 2, 6, 5])
  })
  it('moves a widget sideways into free columns', () => {
    const s = m.nudgeWidget(start(), 'w-2', 'right', false, TYPES)
    expect(box(s, 2)).toEqual([4, 0, 3, 2])
    expect(noOverlap(m.currentBoard(s).widgets)).toBe(true)
  })
  it('pushes what is in the way down when a widget moves or grows into it', () => {
    const s = m.nudgeWidget(start(), 'w-1', 'right', false, TYPES)
    expect(box(s, 1)).toEqual([1, 0, 3, 2])
    expect(noOverlap(m.currentBoard(s).widgets)).toBe(true)
    const g = m.nudgeWidget(start(), 'w-1', 'down', true, TYPES)
    expect(box(g, 1)).toEqual([0, 0, 3, 3])
    expect(box(g, 3)).toEqual([0, 3, 6, 5])
  })
  it('says no at an edge, at the minimum size and with nothing to trade places with', () => {
    const s = start()
    expect(m.nudgeWidget(s, 'w-1', 'left', false, TYPES)).toBe(s)
    expect(m.nudgeWidget(s, 'w-1', 'up', false, TYPES)).toBe(s)
    expect(m.nudgeWidget(s, 'w-4', 'down', false, TYPES)).toBe(s)
    const narrow = m.nudgeWidget(s, 'w-1', 'left', true, TYPES)
    expect(box(narrow, 1)).toEqual([0, 0, 2, 2])
    expect(m.nudgeWidget(narrow, 'w-1', 'left', true, TYPES)).toBe(narrow)
    expect(m.nudgeWidget(s, 'w-1', 'up', true, TYPES)).toBe(s)
    const wide = m.sanitize({ boards: [{ id: 'b-1', name: 'A', widgets: [W(1, 'table', 0, 0, 12, 6)] }] }, CTX)
    expect(m.nudgeWidget(wide, 'w-1', 'right', true, TYPES)).toBe(wide)
    expect(m.nudgeWidget(wide, 'w-1', 'right', false, TYPES)).toBe(wide)
  })
})

describe('the list of boards', () => {
  it('adds, names without a clash, duplicates and opens the new board', () => {
    let s = m.addBoard(fresh(), 'Overview', 'a')
    expect(s.boards.map(b => b.name)).toEqual(['Overview', 'Overview (2)'])
    expect(s.boardId).toBe('b-a')
    s = m.addPresetBoard(s, PRESETS[1], 'r', TYPES)
    expect(m.currentBoard(s)).toMatchObject({ name: 'Risk', preset: 'risk', changed: false })
    s = m.duplicateBoard(s, 'b-overview', 'd')
    expect(m.currentBoard(s).name).toBe('Overview (3)')
    expect(m.currentBoard(s).widgets).toEqual(s.boards[0].widgets)
    expect(m.addBoard(s, '   ', 'z')).toBe(s)
  })
  it('stops at the most boards a member may keep', () => {
    let s = fresh()
    for (let i = 0; i < 40; i++) s = m.addBoard(s, `B${i}`, `s${i}`)
    expect(s.boards).toHaveLength(m.MAX_BOARDS)
  })
  it('renames, reorders and picks', () => {
    let s = m.addBoard(m.addBoard(fresh(), 'Two', 'two'), 'Three', 'three')
    s = m.renameBoard(s, 'b-two', ' Second ')
    s = m.moveBoard(s, 'b-three', 0)
    expect(s.boards.map(b => b.name)).toEqual(['Three', 'Overview', 'Second'])
    expect(m.pickBoard(s, 'b-two').boardId).toBe('b-two')
    expect(m.pickBoard(s, 'b-none')).toBe(s)
    expect(m.renameBoard(s, 'b-two', '')).toBe(s)
    expect(m.moveBoard(s, 'b-three', 0)).toBe(s)
  })
  it('deletes a board but never the last one', () => {
    let s = m.addBoard(fresh(), 'Two', 'two')
    s = m.deleteBoard(s, 'b-two')
    expect(s.boardId).toBe('b-overview')
    expect(m.deleteBoard(s, 'b-overview')).toBe(s)
  })
  it('resets a changed board to its preset and leaves a hand-built one alone', () => {
    let s = fresh()
    expect(m.resetBoard(s, 'b-overview', PRESETS, TYPES)).toBe(s)
    s = m.renameBoard(m.removeWidget(s, s.boards[0].widgets[0].id), 'b-overview', 'Mine')
    const back = m.resetBoard(s, 'b-overview', PRESETS, TYPES)
    expect(back.boards[0].widgets).toEqual(fresh().boards[0].widgets)
    expect(back.boards[0]).toMatchObject({ name: 'Mine', changed: false })
    const own = m.addWidget(m.addBoard(s, 'Own', 'o'), 'stat', 'x', TYPES)
    expect(m.resetBoard(own, 'b-o', PRESETS, TYPES)).toBe(own)
    expect(m.currentBoard(m.clearBoard(own, 'b-o')).widgets).toEqual([])
  })
  it('keeps the workspace settings flat and reports no change as no change', () => {
    let s = m.setSetting(fresh(), 'minSample', 5)
    expect(s.settings).toEqual({ ...fresh().settings, minSample: 5 })
    expect(m.setSetting(s, 'minSample', 5)).toBe(s)
    expect(m.setSetting(s, 'minSample', undefined).settings).toEqual(fresh().settings)
    expect(m.setSetting(s, 'deep', { a: 1 })).toBe(s)
  })
  it('sets several of them at once, as one change, and takes away the ones that are undefined', () => {
    const s = m.setSettings(fresh(), { side: 'Long', setups: ['VCP'] })
    expect(s.settings).toEqual({ ...fresh().settings, side: 'Long', setups: ['VCP'] })
    expect(m.setSettings(s, { side: undefined, setups: ['Flag'], 'no such name!': 1 }).settings).toEqual({ ...fresh().settings, setups: ['Flag'] })
    expect(m.setSettings(s, { side: 'Long', symbol: undefined })).toBe(s)
  })
})

describe('a board that fills the screen', () => {
  it('makes the rows fit the room exactly, and never smaller than a widget can be read at', () => {
    const h = m.fitRowHeight(1021, 16, 7)
    expect(16 * h + 15 * 7).toBeCloseTo(1021)
    expect(m.fitRowHeight(500, 16, 7)).toBe(m.ROW_H)       // too short a window: the ordinary row, and the page scrolls
    expect(m.fitRowHeight(1000, 4, 7)).toBe(m.FIT_MAX)     // a short board is not blown up to fill it
    expect(m.fitRowHeight(0, 16, 7)).toBe(m.ROW_H)
    expect(m.fitRowHeight(900, 0, 7)).toBe(m.ROW_H)
  })
  it('on a tablet the rows only grow: a tall screen is filled, a short one keeps the row a finger needs', () => {
    const tall = m.fitRowHeight(910, 16, 7, m.ROW_H)
    expect(tall).toBeGreaterThan(m.ROW_H)
    expect(16 * tall + 15 * 7).toBeCloseTo(910)
    expect(m.fitRowHeight(700, 16, 7)).toBeLessThan(m.ROW_H)            // a desktop window closes up
    expect(m.fitRowHeight(700, 16, 7, m.ROW_H)).toBe(m.ROW_H)           // a tablet does not
  })
})

describe('the grid', () => {
  it('reads widgets top to bottom, then left to right', () => {
    expect(m.inOrder([W(1, 'stat', 6, 2, 3, 2), W(2, 'stat', 0, 2, 3, 2), W(3, 'stat', 9, 0, 3, 2)]).map(w => w.id)).toEqual(['w-3', 'w-2', 'w-1'])
  })
  it('is exactly as tall as its rows', () => {
    expect(m.heightOf([])).toBe(0)
    expect(m.heightOf([W(1, 'stat', 0, 0, 3, 2), W(2, 'stat', 0, 2, 3, 3)])).toBe(5 * m.ROW_H + 4 * m.GAP)
  })
})

describe('a board for a part of the trading day', () => {
  const two = () => m.addBoard(m.addBoard(fresh(), 'Morning', 'a'), 'Evening', 'b')
  const ids = s => Object.fromEntries(s.boards.map(b => [b.name, b.session || null]))
  it('is set on one board, and giving the same part to another takes it from the first', () => {
    let s = two()
    const [, morning, evening] = s.boards
    s = m.setBoardSession(s, morning.id, 'premarket')
    expect(ids(s)).toEqual({ Overview: null, Morning: 'premarket', Evening: null })
    expect(m.sessionBoard(s, 'premarket').name).toBe('Morning')
    s = m.setBoardSession(s, evening.id, 'premarket')
    expect(ids(s)).toEqual({ Overview: null, Morning: null, Evening: 'premarket' })
    s = m.setBoardSession(s, morning.id, 'postclose')
    expect(ids(s)).toEqual({ Overview: null, Morning: 'postclose', Evening: 'premarket' })
    expect(m.sessionBoard(s, 'market')).toBeNull()
  })
  it('is cleared with null, and anything that is not a part of the day changes nothing', () => {
    let s = two()
    const morning = s.boards[1]
    s = m.setBoardSession(s, morning.id, 'market')
    expect(m.setBoardSession(s, morning.id, 'lunch')).toBe(s)
    expect(m.setBoardSession(s, morning.id, 'market')).toBe(s)
    expect(m.setBoardSession(s, 'b-nope', 'market')).toBe(s)
    const cleared = m.setBoardSession(s, morning.id, null)
    expect('session' in cleared.boards[1]).toBe(false)
    expect(m.sessionBoard(cleared, 'market')).toBeNull()
  })
  it('is stored, read back, and held by only the first board when two were stored with it', () => {
    let s = two()
    s = m.setBoardSession(s, s.boards[2].id, 'postclose')
    expect(m.sanitize(m.serialize(s, CTX), CTX)).toEqual(s)
    const raw = { boardId: 'b-1', boards: [{ id: 'b-1', name: 'A', session: 'market', widgets: [] }, { id: 'b-2', name: 'B', session: 'market', widgets: [] }, { id: 'b-3', name: 'C', session: 'brunch', widgets: [] }] }
    expect(m.sanitize(raw, CTX).boards.map(b => b.session || null)).toEqual(['market', null, null])
    // a board that is for no part of the day is stored exactly as it was before there were any
    expect(JSON.parse(m.serialize(fresh(), CTX)).boards.every(b => !('session' in b))).toBe(true)
  })
  it('comes with a preset made for that part of the day, unless a board already holds it', () => {
    const preset = { id: 'pre', name: 'Before the open', session: 'premarket', widgets: [{ type: 'stat', x: 0, y: 0, w: 3, h: 2 }] }
    let s = m.addPresetBoard(fresh(), preset, 'a', TYPES)
    expect(m.sessionBoard(s, 'premarket').name).toBe('Before the open')
    s = m.addPresetBoard(s, preset, 'b', TYPES)
    expect(s.boards.map(b => b.session || null)).toEqual([null, 'premarket', null])
    expect(m.duplicateBoard(s, s.boards[1].id, 'c').boards.at(-1).session).toBeUndefined()
  })
})

describe('stripMore: which ends of the tab strip hide a tab', () => {
  it('says left, right, both or neither, and lets a part of a pixel pass', async () => {
    const { stripMore } = await import('./boardModel')
    expect(stripMore(0, 600, 600)).toBe('')
    expect(stripMore(0.5, 600, 601)).toBe('')
    expect(stripMore(0, 600, 700)).toBe('right')
    expect(stripMore(50, 600, 700)).toBe('both')
    expect(stripMore(100, 600, 700)).toBe('left')
  })
})

describe('stripScroll: the open board\'s tab stays in view', () => {
  it('leaves the strip alone when the tab already shows', async () => {
    const { stripScroll } = await import('./boardModel')
    expect(stripScroll(0, 600, 100, 80)).toBe(0)
    expect(stripScroll(200, 600, 300, 80)).toBe(200)
  })
  it('scrolls just far enough, with a little of the neighbour showing, and never below zero', async () => {
    const { stripScroll } = await import('./boardModel')
    expect(stripScroll(0, 600, 580, 90)).toBe(580 + 90 + 24 - 600)     // cut off on the right
    expect(stripScroll(400, 600, 300, 80)).toBe(300 - 24)              // hidden on the left
    expect(stripScroll(50, 600, 10, 80)).toBe(0)
    expect(stripScroll(0, 600, 590, 90, 0)).toBe(80)
  })
  it('does nothing with boxes it cannot read', async () => {
    const { stripScroll } = await import('./boardModel')
    expect(stripScroll(12, 0, 580, 90)).toBe(12)
    expect(stripScroll(12, 600, NaN, 90)).toBe(12)
  })
})

describe('tabs in one slot, and widgets floating over the board', () => {
  // A board of three: two side by side, one under them.
  const three = () => {
    let s = m.addBoard(fresh(), 'Tabs', 't')
    s = m.addWidget(s, 'stat', 'a', TYPES)
    s = m.addWidget(s, 'stat', 'b', TYPES)
    s = m.addWidget(s, 'chart', 'c', TYPES)
    return s
  }
  const ws = s => m.currentBoard(s).widgets
  const one = (s, id) => ws(s).find(w => w.id === `w-${id}`)
  const placed = s => ws(s).filter(m.isPlaced)

  it('docks a widget into another one\'s slot as its open tab, and the board closes the gap', () => {
    let s = three()
    s = m.dockWidget(s, 'w-b', 'w-a', TYPES)
    expect(one(s, 'b').opts.dock).toBe('w-a')
    expect(one(s, 'a').opts.tab).toBe('w-b')
    expect(m.tabsOf(ws(s), 'w-a').map(w => w.id)).toEqual(['w-a', 'w-b'])
    expect(m.openTab(ws(s), 'w-a').id).toBe('w-b')
    expect(placed(s).map(w => w.id)).toEqual(['w-a', 'w-c'])
    expect(noOverlap(placed(s))).toBe(true)
  })
  it('refuses to dock into itself, into a tab, or into a floating widget', () => {
    let s = m.dockWidget(three(), 'w-b', 'w-a', TYPES)
    expect(m.dockWidget(s, 'w-a', 'w-a', TYPES)).toBe(s)
    expect(m.dockWidget(s, 'w-c', 'w-b', TYPES)).toBe(s)
    s = m.floatWidget(s, 'w-c', { fx: 10, fy: 10 }, TYPES)
    expect(m.dockWidget(s, 'w-b', 'w-c', TYPES)).toBe(s)
  })
  it('picks a tab, and the host\'s own id shows the host', () => {
    let s = m.dockWidget(three(), 'w-b', 'w-a', TYPES)
    s = m.pickTab(s, 'w-a', 'w-a')
    expect(one(s, 'a').opts?.tab).toBeUndefined()
    expect(m.pickTab(s, 'w-a', 'w-c')).toBe(s)
    s = m.pickTab(s, 'w-a', 'w-b')
    expect(m.openTab(ws(s), 'w-a').id).toBe('w-b')
  })
  it('undocks a tab back onto the board in a free gap, and its slot shows its host again', () => {
    let s = m.dockWidget(three(), 'w-b', 'w-a', TYPES)
    s = m.undockWidget(s, 'w-b', TYPES)
    expect(m.isPlaced(one(s, 'b'))).toBe(true)
    expect(one(s, 'a').opts?.tab).toBeUndefined()
    expect(noOverlap(placed(s))).toBe(true)
  })
  it('hands a removed host\'s slot to its first tab, box and all', () => {
    let s = m.dockWidget(three(), 'w-b', 'w-a', TYPES)
    s = m.dockWidget(s, 'w-c', 'w-a', TYPES)
    const was = box(s, 'a')
    s = m.removeWidget(s, 'w-a')
    expect(m.isPlaced(one(s, 'b'))).toBe(true)
    expect(box(s, 'b')).toEqual(was)
    expect(one(s, 'c').opts.dock).toBe('w-b')
    // the open tab (c) stays open in the slot's new host
    expect(m.openTab(ws(s), 'w-b').id).toBe('w-c')
  })
  it('brings a host\'s tabs along when it docks somewhere else', () => {
    let s = m.dockWidget(three(), 'w-b', 'w-a', TYPES)
    s = m.dockWidget(s, 'w-a', 'w-c', TYPES)
    expect(m.tabsOf(ws(s), 'w-c').map(w => w.id)).toEqual(['w-c', 'w-a', 'w-b'])
    expect(placed(s).map(w => w.id)).toEqual(['w-c'])
  })
  it('floats a widget at a box kept inside its limits, moves it, and drops it back on the grid', () => {
    let s = m.floatWidget(three(), 'w-c', { fx: -50, fy: 30, fw: 10, fh: 99999 }, TYPES)
    expect(one(s, 'c').opts).toMatchObject({ float: true, fx: 0, fy: 30, fw: m.FLOAT_MIN.w, fh: m.FLOAT_MAX.h })
    expect(placed(s).map(w => w.id)).toEqual(['w-a', 'w-b'])
    s = m.moveFloat(s, 'w-c', { fx: 200 })
    expect(one(s, 'c').opts.fx).toBe(200)
    expect(m.moveFloat(s, 'w-c', { fx: 200 })).toBe(s)
    s = m.dropFloat(s, 'w-c', TYPES)
    expect(one(s, 'c').opts).toBeUndefined()
    expect(noOverlap(placed(s))).toBe(true)
  })
  it('lets a floated host leave its tabs behind in the slot', () => {
    let s = m.dockWidget(three(), 'w-b', 'w-a', TYPES)
    s = m.floatWidget(s, 'w-a', {}, TYPES)
    expect(m.isPlaced(one(s, 'b'))).toBe(true)
    expect(m.isFloating(one(s, 'a'))).toBe(true)
  })
  it('a drag proposal that names only the grid\'s widgets keeps the tabs and the floating ones', () => {
    let s = m.dockWidget(three(), 'w-b', 'w-a', TYPES)
    s = m.floatWidget(s, 'w-c', {}, TYPES)
    const next = m.acceptLayout(s, [{ i: 'w-a', x: 6, y: 0, w: 3, h: 2 }], TYPES)
    expect(box(next, 'a')).toEqual([6, 0, 3, 2])
    expect(ws(next)).toHaveLength(3)
  })
  it('a copy of a tab or a floating widget lands on the grid', () => {
    let s = m.dockWidget(three(), 'w-b', 'w-a', TYPES)
    s = m.duplicateWidget(s, 'w-b', 'd', TYPES)
    expect(m.isPlaced(one(s, 'd'))).toBe(true)
  })
  it('repairs what was stored: a tab of a missing host, a tab of a tab, an open tab that is not one', () => {
    const raw = { boardId: 'b-1', boards: [{ id: 'b-1', name: 'x', widgets: [
      W('a', 'stat', 0, 0, 3, 2, { opts: { tab: 'w-z' } }),
      W('b', 'stat', 3, 0, 3, 2, { opts: { dock: 'w-gone' } }),
      W('c', 'stat', 6, 0, 3, 2, { opts: { dock: 'w-d' } }),
      W('d', 'stat', 9, 0, 3, 2, { opts: { dock: 'w-a' } }),
      W('e', 'stat', 0, 2, 3, 2, { opts: { float: true, fx: 'x', fw: 5 } }),
    ] }] }
    const s = m.sanitize(raw, CTX)
    expect(one(s, 'a').opts).toBeUndefined()
    expect(m.isPlaced(one(s, 'b'))).toBe(true)
    expect(m.isPlaced(one(s, 'c'))).toBe(true)
    expect(one(s, 'd').opts.dock).toBe('w-a')
    expect(one(s, 'e').opts).toMatchObject({ float: true, fx: 24, fw: m.FLOAT_MIN.w })
    expect(noOverlap(placed(s))).toBe(true)
  })
})
describe('adding a widget as a tab', () => {
  it('docks it into the slot named and opens it there; a slot that is not on the grid sends it to the grid', () => {
    let s = m.addBoard(fresh(), 'Tabs', 't')
    s = m.addWidget(s, 'stat', 'a', TYPES)
    s = m.addWidget(s, 'chart', 'b', TYPES, { opts: { dock: 'w-a' } })
    const ws = m.currentBoard(s).widgets
    expect(m.openTab(ws, 'w-a').id).toBe('w-b')
    s = m.addWidget(s, 'stat', 'c', TYPES, { opts: { dock: 'w-b' } })
    expect(m.isPlaced(m.currentBoard(s).widgets.find(w => w.id === 'w-c'))).toBe(true)
  })
})
