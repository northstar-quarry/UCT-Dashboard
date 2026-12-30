// The starter boards went from eight to six on 2026-12-28 (boardModel.tidied): what a member keeps, what is folded, and
// who is offered the new set. Nothing a member changed may ever be taken from them.
import { describe, expect, it } from 'vitest'
import * as m from './boardModel'
import { PRESETS, presetById } from './presets'
import { TYPES } from './widgetRegistry'

const OLD = ['today', 'trades', 'calendar', 'notebook', 'compass', 'overview', 'edge', 'risk']       // the old order
const board = (id, more = {}) => ({ ...m.boardFromPreset(presetById(id), `b-${id}`, TYPES), ...(id === 'overview' ? { name: 'Overview' } : {}), ...more })
const before = (more = {}, ids = OLD, at = 'b-today') => ({ boards: ids.map(id => board(id, more[id])), boardId: at, settings: { sections: 1 } })
const changed = { changed: true }
const names = s => s.boards.map(b => b.name)
const tidy = s => m.tidied(s, PRESETS, TYPES)
const take = s => m.takeStarters(s, PRESETS, TYPES)

describe('boards from before the starters were cut to six', () => {
  it('Overview, Edge and Risk nobody changed become one, Performance, before Compass; nothing is offered', () => {
    const s = tidy(before())
    expect(names(s)).toEqual(['Today', 'Trades', 'Calendar', 'Notebook', 'Performance', 'Compass'])
    expect(names(s)).toEqual(PRESETS.filter(p => p.starter).map(p => p.name))
    expect(s.settings).toEqual({ sections: 1, tidy: 1 })
    expect(s.boards.find(b => b.name === 'Performance').widgets.map(w => w.type).sort()).toEqual(presetById('overview').widgets.map(w => w.type).sort())
  })
  it('is done once: a state it has seen is handed back as it is', () => {
    const s = tidy(before())
    expect(tidy(s)).toBe(s)
    const later = { ...s, boards: [...s.boards, board('edge')] }           // added by hand afterwards: theirs to keep
    expect(tidy(later)).toBe(later)
  })
  it('a member who was on one of the three is on Performance after it', () => {
    for (const at of ['b-overview', 'b-edge', 'b-risk']) {
      const s = tidy(before({}, OLD, at))
      expect(m.currentBoard(s).name).toBe('Performance')
    }
  })
  it('a board they changed or named is theirs: it stays, widgets and all', () => {
    const mine = board('edge', { changed: true, name: 'My edge' }), s = tidy(before({ edge: { changed: true, name: 'My edge' } }))
    expect(s.boards.find(b => b.id === 'b-edge')).toEqual(mine)
    expect(names(s)).toEqual(['Today', 'Trades', 'Calendar', 'Notebook', 'Performance', 'Compass', 'My edge'])
    expect(tidy(before({ overview: { name: 'Money' } })).boards.map(b => b.name)).toContain('Money')     // only its name was theirs
  })
  // Renaming and duplicating never marked a board as changed, so all of these were folded away with their names.
  it('nor is one they named or copied without changing anything on it', () => {
    const copy = { ...board('risk'), id: 'b-copy', name: 'Prop account risk' }
    const was = before({ edge: { name: 'Setups I trade' } })
    const s = tidy({ ...was, boards: [...was.boards, copy] })
    expect(names(s)).toEqual(['Today', 'Trades', 'Calendar', 'Notebook', 'Performance', 'Compass', 'Setups I trade', 'Prop account risk'])
    for (const [id, preset] of [['b-edge', 'edge'], ['b-copy', 'risk']]) expect(s.boards.find(b => b.id === id).preset).toBe(preset)
    expect(s.boards.find(b => b.id === 'b-copy')).toEqual(copy)
  })
  it('an Overview with a name of its own keeps it, wherever it stands, and is the one the other two go into', () => {
    const named = { overview: { name: 'Money' } }
    for (const ids of [OLD, ['today', 'edge', 'risk', 'overview']]) {
      const s = tidy(before(named, ids, 'b-edge'))
      expect(names(s).filter(n => ['Money', 'Performance', 'Edge', 'Risk'].includes(n))).toEqual(['Money'])
      expect(m.currentBoard(s).name).toBe('Money')
    }
    const plain = { ...board('overview'), id: 'b-plain' }, was = before(named)
    expect(names(tidy({ ...was, boards: [...was.boards, plain] })).filter(n => ['Money', 'Performance'].includes(n)).sort()).toEqual(['Money', 'Performance'])
  })
  it('the time of day a folded board was for goes to the board it became', () => {
    expect(tidy(before({ risk: { session: 'postclose' } })).boards.find(b => b.name === 'Performance').session).toBe('postclose')
  })
  it('a member who deleted all three is not given one back', () => {
    const s = tidy(before({}, ['today', 'trades']))
    expect(names(s)).toEqual(['Today', 'Trades'])
    expect(s.settings.tidy).toBe(1)
  })
  it('the new set is offered only to a member who is without a new layout: never for a board they already have', () => {
    const offered = (more, ids) => tidy(before(more, ids)).settings.tidy === 2
    expect(offered({ today: changed })).toBe(true)
    expect(offered({ calendar: changed })).toBe(true)
    expect(offered({ overview: changed }, ['today', 'overview'])).toBe(true)
    expect(offered({ edge: changed }, ['today', 'edge'])).toBe(true)        // no Performance at all
    expect(offered({ edge: changed })).toBe(false)                          // Overview became Performance beside it
    expect(offered({ trades: changed, compass: changed })).toBe(false)      // those starters did not change
  })
})

describe('taking the new starters', () => {
  it('puts them first, in order, and keeps every changed board after them under a name of its own', () => {
    const was = tidy(before({ today: changed, calendar: { changed: true, session: 'premarket' } }))
    const s = take(was)
    expect(names(s)).toEqual(['Today', 'Trades', 'Calendar', 'Notebook', 'Performance', 'Compass', 'My Today', 'My Calendar'])
    expect(s.settings.tidy).toBe(1)
    const mine = s.boards.find(b => b.name === 'My Today')
    expect(mine.widgets).toEqual(was.boards.find(b => b.id === 'b-today').widgets)
    expect(mine.preset).toBeNull()                                           // it is theirs now: "Reset" cannot replace it
    expect(s.boards.filter(b => b.preset === 'today')).toHaveLength(1)
    expect(new Set(s.boards.map(b => b.id)).size).toBe(s.boards.length)
    // one board for each part of the day
    const held = s.boards.map(b => b.session).filter(Boolean)
    expect(new Set(held).size).toBe(held.length)
  })
  it('leaves the part of the day with a board of theirs that is for it', () => {
    const mine = { id: 'b-mine', name: 'My day', preset: 'swing', changed: true, widgets: [], session: 'market' }
    const was = tidy(before({ today: { changed: true, session: undefined } }))
    const s = take({ ...was, boards: [...was.boards, mine] })
    expect(s.boards.find(b => b.id === 'b-mine').session).toBe('market')
    expect(s.boards.filter(b => b.session === 'market')).toHaveLength(1)
    expect(names(s)[0]).toBe('Today')
  })
  it('never drops a board to make room for one of ours', () => {
    const own = Array.from({ length: m.MAX_BOARDS - 1 }, (_, i) => ({ id: `b-own-${i}`, name: `Own ${i}`, preset: null, changed: false, widgets: [] }))
    const was = { boards: [board('today', changed), ...own], boardId: 'b-today', settings: { sections: 1, tidy: 2 } }
    const s = take(was)
    expect(s.boards.length).toBeLessThanOrEqual(m.MAX_BOARDS)
    for (const b of was.boards) expect(s.boards.some(x => x.id === b.id), b.name).toBe(true)
  })
  it('what it leaves is what is stored: it reads back the same', () => {
    const ctx = { presets: PRESETS, types: TYPES }, s = m.sanitize(m.serialize(take(tidy(before({ today: changed }))), ctx), ctx)
    expect(m.sanitize(m.serialize(s, ctx), ctx)).toEqual(s)
    expect(names(s)[0]).toBe('Today')
    expect(names(s)).toContain('My Today')
  })
})
