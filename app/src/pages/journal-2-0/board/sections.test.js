// An old Journal page's address opens the member's board for it, and a board's address leads back to it.
import { describe, expect, it } from 'vitest'
import { addressOf, boardFor, isNotebookBoard, pathOf, sectionOf } from './sections'
import { MAX_BOARDS, currentBoard, openAt, sanitize, withSections } from './boardModel'
import { PRESETS } from './presets'
import { TYPES } from './widgetRegistry'

const CTX = { presets: PRESETS, types: TYPES }
const fresh = () => sanitize(null, CTX)
const W = (id, type, more) => ({ id, type, x: 0, y: 0, w: 12, h: 10, ...more })
const B = (id, preset, widgets, more) => ({ id, name: id, preset, changed: true, widgets, ...more })
const S = (boards, boardId = boards[0].id) => sanitize({ v: 1, boardId, boards, settings: { sections: 1 } }, CTX)

describe('addresses', () => {
  it('reads a page a board stands for, a page that is only a page, and the boards themselves', () => {
    expect(addressOf('/journal')).toEqual({})
    expect(addressOf('/journal/boards/')).toEqual({})
    expect(addressOf('/journal/Trades')).toEqual({ section: 'trades' })
    expect(addressOf('/journal/notebook')).toEqual({ section: 'notebook' })
    for (const p of ['/journal/accounts', '/journal/community', '/journal/notebook/setups', '/journal/notebook/research/NVDA']) expect(addressOf(p)).toEqual({ page: true })
  })
  it('every page has a starter board, and that board leads back to the page', () => {
    for (const name of ['trades', 'calendar', 'notebook', 'compass']) {
      const got = boardFor(fresh(), name)
      expect(got.board.preset).toBe(name)
      expect(addressOf(pathOf(got.board))).toEqual({ section: name })
    }
  })
  it('a board that no longer holds the page has the plain address', () => {
    expect(pathOf(B('b-1', 'trades', [W('w-1', 'net-pnl')]))).toBe('/journal')
    expect(pathOf(B('b-1', null, [W('w-1', 'trade-log')]))).toBe('/journal')
    expect(sectionOf(null)).toBe(null)
  })
  it('one Notebook alone is the Notebook page, whatever the board is called', () => {
    const alone = B('b-1', null, [W('w-1', 'notebook-page')])
    expect(isNotebookBoard(alone)).toBe(true)
    expect(pathOf(alone)).toBe('/journal/notebook')
    expect(isNotebookBoard(B('b-1', 'notebook', [W('w-1', 'notebook-page'), W('w-2', 'net-pnl')]))).toBe(false)
  })
})

describe('the board for a page', () => {
  const two = S([B('b-a', 'trades', [W('w-1', 'trade-log')]), B('b-b', 'trades', [W('w-2', 'trade-log')]), B('b-c', null, [W('w-3', 'month-calendar')])], 'b-b')
  it('stays on the open board when that one stands for the page', () => {
    expect(boardFor(two, 'trades').board.id).toBe('b-b')
    expect(boardFor({ ...two, boardId: 'b-c' }, 'trades').board.id).toBe('b-a')
  })
  it('takes any board that holds it when none is named for it, and says when there is none', () => {
    expect(boardFor(two, 'calendar').board.id).toBe('b-c')
    expect(boardFor(two, 'notebook')).toBe(null)
    expect(boardFor(two, 'nonsense')).toBe(null)
  })
  it('names the widget the address asks for, and needs a board that has it', () => {
    expect(boardFor(two, 'trades', '?seg=closed').widget.id).toBe('w-2')
    expect(boardFor(two, 'trades', '?openTrade=9').widget.id).toBe('w-2')
    expect(boardFor(two, 'trades', '?seg=open')).toBe(null)
    expect(boardFor(two, 'trades').widget).toBe(null)
  })
  it('Compass opens the part the address names: its tab, else the page that has them all', () => {
    const st = fresh()
    const got = boardFor(st, 'compass', '?part=day')
    expect([got.board.preset, got.widget.type]).toEqual(['compass', 'day-recap'])
    const host = currentBoard(openAt(st, got.board.id, got.widget.id)).widgets.find(w => w.type === 'week-review')
    expect(host.opts.tab).toBe(got.widget.id)
    expect(boardFor(st, 'compass', '?part=week').widget.type).toBe('week-review')
    expect(boardFor(st, 'compass', '?part=nonsense').widget).toBe(null)
    expect(boardFor(S([B('b-a', 'compass', [W('w-1', 'compass-page')])]), 'compass', '?part=day').widget.id).toBe('w-1')
    expect(boardFor(S([B('b-a', 'compass', [W('w-1', 'coach-chat')])]), 'compass', '?part=day')).toBe(null)      // then the page itself is shown
  })
  it('opens the tab the address names, without marking the board as changed', () => {
    const st = fresh()
    const got = boardFor(st, 'trades', '?seg=closed')
    const after = openAt(st, got.board.id, got.widget.id)
    const host = currentBoard(after).widgets.find(w => w.type === 'open-book')
    expect(host.opts.tab).toBe(got.widget.id)
    expect(currentBoard(after).changed).toBe(false)
    const back = boardFor(after, 'trades', '?seg=open')
    expect(currentBoard(openAt(after, back.board.id, back.widget.id)).widgets.find(w => w.type === 'open-book').opts?.tab).toBeUndefined()
  })
})

describe('the section boards given once to older boards', () => {
  const old = sanitize({ v: 1, boardId: 'b-mine', boards: [B('b-mine', 'overview', [W('w-1', 'net-pnl')])], settings: { range: 'ytd' } }, CTX)
  it('come before the member\'s own, which stay as they were and stay open', () => {
    const got = withSections(old, PRESETS, TYPES)
    expect(got.boards.map(b => b.preset)).toEqual([...PRESETS.filter(p => p.section).map(p => p.id), 'overview'])
    expect(got.boardId).toBe('b-mine')
    expect(got.boards.at(-1)).toEqual(old.boards[0])
    expect(got.settings).toEqual({ range: 'ytd', sections: 1 })
  })
  it('are given once: one the member deletes stays deleted, a new member never gets them twice', () => {
    const got = withSections(old, PRESETS, TYPES)
    const less = { ...got, boards: got.boards.filter(b => b.preset !== 'calendar') }
    expect(withSections(less, PRESETS, TYPES)).toBe(less)
    const st = fresh()
    expect(withSections(st, PRESETS, TYPES)).toBe(st)
  })
  it('never go over the most boards a member can have, and never repeat one they made', () => {
    const many = { ...old, boards: Array.from({ length: MAX_BOARDS - 1 }, (_, i) => ({ ...old.boards[0], id: `b-${i}`, name: `B${i}` })) }
    expect(withSections(many, PRESETS, TYPES).boards).toHaveLength(MAX_BOARDS)
    const has = { ...old, boards: [B('b-t', 'trades', [W('w-1', 'trade-log')])] }
    expect(withSections(has, PRESETS, TYPES).boards.filter(b => b.preset === 'trades')).toHaveLength(1)
  })
})
