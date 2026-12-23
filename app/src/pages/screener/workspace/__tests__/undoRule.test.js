// What Undo gives back: the board as it was, and never the screen a widget had open.
import { expect, it } from 'vitest'
import * as m from '../boardModel'
import { TYPES, RESULTS } from '../widgetTypes'

const w = (id, over = {}) => ({ id, type: RESULTS, x: 0, y: 0, w: 8, h: 20, color: 'A', ...over })
const state = (widgets, over = {}) => ({ boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name: 'One', preset: null, changed: true, widgets }], ...over })

it('a step for Undo is a change to the board, not a widget writing its own state', () => {
  const tab = { id: 't-1', type: 'chart', color: 'A', opts: { tf: 'D' } }
  const s = state([w('w-1', { opts: { spec: 1 }, wtabs: [tab], activeWtab: 0 })])
  const is = s.boards[0].widgets[0]
  expect(m.isBoardEdit(s, 'w-1', { ...is, opts: { spec: 2 }, activeWtab: 1, wtabs: [{ ...tab, opts: { tf: 'W' } }] })).toBe(false)
  for (const edit of [{ color: 'B' }, { type: 'chart' }, { wtabs: [] }, { wtabs: [{ ...tab, color: 'C' }] }, { mainTabName: 'Mine' }]) {
    expect(m.isBoardEdit(s, 'w-1', { ...is, ...edit }), JSON.stringify(edit)).toBe(true)
  }
  expect(m.isBoardEdit(s, 'gone', is)).toBe(false)
})
it('a move is undone and the screen opened since stays open', () => {
  const before = state([w('w-1', { opts: { spec: 'old' } }), w('w-2', { x: 8 })])
  const now = state([w('w-1', { x: 16, color: 'B', opts: { spec: 'new' } }), w('w-2', { x: 8 })], { settings: { merged: true } })
  const back = m.undoTo(before, now)
  expect(back.boards[0].widgets[0]).toMatchObject({ x: 0, color: 'A', opts: { spec: 'new' } })
  expect(back.settings).toEqual({ merged: true })
})
it('a widget closed since comes back with the screen it had; one of another type keeps its own', () => {
  const before = state([w('w-1', { opts: { spec: 'old' } }), w('w-2', { x: 8, opts: { spec: 'b' } })])
  const back = m.undoTo(before, state([w('w-1', { type: 'chart', opts: { tf: 'D' } })]))
  expect(back.boards[0].widgets.map(x => x.opts)).toEqual([{ spec: 'old' }, { spec: 'b' }])
})
it('the board the member is on stays open, unless the undo takes it away', () => {
  const one = state([w('w-1')]), second = { id: 'b-2', name: 'Two', preset: null, changed: false, widgets: [] }
  const both = { ...one, boards: [...one.boards, second], boardId: 'b-2' }
  expect(m.undoTo({ ...both, boardId: 'b-1' }, both).boardId).toBe('b-2')
  expect(m.undoTo(one, both).boardId).toBe('b-1')
  expect(TYPES[RESULTS].minW).toBeGreaterThan(0)
})
