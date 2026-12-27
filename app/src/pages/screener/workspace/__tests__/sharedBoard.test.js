// What goes with a board that is shared, and what a shared one becomes (sharedBoard.js). The server's half, and the two
// lists held together: tests/test_screener_shared_boards.py.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import * as old from '../../focus/board/boardModel'
import { boardFromPreset, cleanWidgets, inOrder } from '../boardModel'
import { OPTION_PRESETS, PHONE_PRESETS, PRESETS, TABLET_PRESETS, presetsFor } from '../presets'
import { fromShared, toShared } from '../sharedBoard'
import { HEAT, NUMBERS, PHONE_TYPES, RESULTS, SCREENS, TYPES, WHY } from '../widgetTypes'

const WIDE = { types: TYPES }, PHONE = { types: PHONE_TYPES, phone: true }
const W = (id, type, x, y, w, h, opts, more) => ({ id, type, x, y, w, h, color: 'A', ...(opts ? { opts } : {}), ...more })
const FIXTURE = resolve(process.cwd(), '../tests/fixtures/screener_shared_boards.json')

describe('the ready-made boards', () => {
  const all = [...PRESETS, ...TABLET_PRESETS, ...PHONE_PRESETS]
  it('have no table and no heat map in them, anywhere', () => {
    expect(all.flatMap(p => p.widgets).filter(w => w.type === HEAT || w.opts?.rows === 'table')).toEqual([])
  })
  it('have an id each, and a phone draws every widget of its own, results first', () => {
    expect(new Set(all.map(p => p.id)).size).toBe(all.length)
    for (const p of PHONE_PRESETS) {
      expect(p.widgets[0].type).toBe(RESULTS)
      expect(cleanWidgets(p.widgets.map((w, i) => ({ ...w, id: `w-${i}` })), PHONE_TYPES).map(({ type, y }) => [type, y])).toEqual(p.widgets.map(({ type, y }) => [type, y]))
      expect(p.widgets.every(w => PHONE_TYPES[w.type])).toBe(true)
    }
  })
  it('come back as they were when one is shared and used', () => {
    for (const tier of [null, 'tablet', 'phone']) {
      for (const p of presetsFor(tier)) {
        const at = tier === 'phone' ? PHONE : WIDE
        expect(fromShared(toShared(boardFromPreset(p, 'b-1', at.types), { phone: tier === 'phone' }), at)).toEqual(inOrder(p.widgets))
      }
    }
  })
  it('are what the server is tested with (UPDATE_SHARED_BOARDS=1 writes the file)', () => {
    const boards = Object.fromEntries([...PRESETS, ...TABLET_PRESETS, ...OPTION_PRESETS].map(p => [p.id, toShared(boardFromPreset(p, 'b-1', TYPES))])
      .concat(PHONE_PRESETS.map(p => [p.id, toShared(boardFromPreset(p, 'b-1', PHONE_TYPES), { phone: true })])))
    if (process.env.UPDATE_SHARED_BOARDS === '1') writeFileSync(FIXTURE, `${JSON.stringify(boards, null, 1)}\n`)
    expect(JSON.parse(readFileSync(FIXTURE, 'utf8'))).toEqual(boards)
  })
})

describe('a board that is shared', () => {
  const secret = { spec: { filters: [{ key: 'SECRET' }] }, screen: { id: 'SECRET' }, part: { text: 'SECRET' }, asOf: 'SECRET', of: 'SECRET', with: 'SECRET', sym: 'SECRET' }
  it('leaves behind its screens, stocks, days and names, in widgets and in tabs', () => {
    const board = { id: 'SECRET', name: 'SECRET', widgets: [
      W('SECRET', RESULTS, 0, 0, 8, 20, { ...secret, rows: 'table', cols: ['price'], logos: true }, { title: 'SECRET', mainTabName: 'SECRET', activeWtab: 1, wtabs: [{ id: 'SECRET', type: 'chart', color: 'B', name: 'SECRET', opts: { ...secret, tf: 'W', settings: { bg: '#SECRET' } } }] }),
      W('w-2', 'watchlist', 8, 0, 8, 20, { ...secret, settings: { bg: '#SECRET' } }),
    ] }
    const out = toShared(board)
    for (const eachOwn of [false, true]) expect(JSON.stringify(toShared(board, { eachOwn }))).not.toContain('SECRET') // a Charts widget wears the chart of whoever uses it
    expect(out.widgets).toEqual([
      { type: RESULTS, color: 'A', opts: { rows: 'table', cols: ['price'], logos: true }, x: 0, y: 0, w: 8, h: 20, tabs: [{ type: 'chart', color: 'B', opts: { tf: 'W' } }] },
      { type: 'watchlist', color: 'A', x: 8, y: 0, w: 8, h: 20 },
    ])
  })
  it('numbers its lists in reading order, so each opens another screen of whoever uses it', () => {
    const out = toShared({ widgets: [W('w-3', RESULTS, 16, 0, 8, 20, { nth: 9 }), W('w-1', RESULTS, 0, 0, 8, 20), W('w-2', RESULTS, 8, 0, 8, 20, { nth: 9 })] })
    expect(out.widgets.map(w => [w.x, w.opts?.nth])).toEqual([[0, undefined], [8, 1], [16, 2]])
  })
  it('takes the colours a widget really wears: its own where it stepped out of the board, or where no widget follows the board', () => {
    const look = { bg: '#101010', upColor: '#00ff00', fontSize: 13, somethingElse: 1 }
    const board = { widgets: [W('w-1', WHY, 0, 0, 8, 20, { settings: look }), W('w-2', NUMBERS, 8, 0, 8, 20, { settings: look, ownLook: true })] }
    const mine = { settings: { bg: '#101010', upColor: '#00ff00', fontSize: 13 }, ownLook: true }
    expect(toShared(board).widgets.map(w => w.opts)).toEqual([{ settings: { fontSize: 13 } }, mine])
    expect(toShared(board, { eachOwn: true }).widgets.map(w => w.opts)).toEqual([mine, mine])
  })
})

describe('a shared board, here', () => {
  const wide = toShared({ widgets: [W('w-1', 'chart', 0, 0, 12, 20), W('w-2', RESULTS, 12, 0, 12, 20, { rows: 'two' }, { activeWtab: 0, wtabs: [{ id: 't-1', type: NUMBERS, color: 'A' }] })] })
  it('keeps its tabs on a computer; on a phone its widgets stand in a row and the ones a phone has no room for are left out', () => {
    expect(fromShared(wide, WIDE).map(w => [w.type, w.wtabs?.map(t => t.type)])).toEqual([['chart', undefined], [RESULTS, [NUMBERS]]])
    expect(fromShared(wide, PHONE).map(w => [w.type, w.y, w.h, w.opts])).toEqual([[RESULTS, 0, 1, { rows: 'two' }], [NUMBERS, 1, 1, {}]])
  })
  it('is nothing where it cannot be drawn: a phone’s on a computer, no widget known here, or not a board', () => {
    const phone = toShared({ widgets: [W('w-1', RESULTS, 0, 0, 24, 1)] }, { phone: true })
    expect(fromShared(phone, WIDE)).toBeNull()
    expect(fromShared(phone, PHONE)).toHaveLength(1)
    expect(fromShared({ v: 2, for: 'wide', widgets: [{ type: 'screenOfTomorrow', x: 0, y: 0, w: 5, h: 5, color: 'A' }] }, WIDE)).toBeNull()
    // a list alone is no board to open: every phone board starts with one
    expect(fromShared(toShared({ widgets: [W('w-1', RESULTS, 0, 0, 8, 20), W('w-2', 'chart', 8, 0, 16, 20)] }), PHONE)).toBeNull()
    expect(fromShared({ v: 2, for: 'wide', widgets: [{ type: 'chart', x: 0, y: 0, w: 5, h: 5, color: 'A' }] }, PHONE)).toBeNull()
    for (const bad of [null, {}, { v: 2 }, { v: 2, for: 'wide', widgets: [null] }, { widgets: [null] }]) expect(fromShared(bad, WIDE)).toBeNull()
  })
  it('takes the older scan-board layouts, each widget as the one that followed it', () => {
    for (const p of old.PRESETS) {
      const got = fromShared({ widgets: p.widgets }, WIDE)
      expect(got.map(w => [w.x, w.y, w.w, w.h])).toEqual([...p.widgets].map(w => [w.x, w.y, w.w, w.h]))
      expect(got.every(w => TYPES[w.type])).toBe(true)
    }
    expect(fromShared({ widgets: [{ type: 'screens', x: 0, y: 0, w: 4, h: 20 }, { type: 'results', x: 4, y: 0, w: 8, h: 20, opts: { rows: 'cards' } }, { type: 'details', x: 12, y: 0, w: 8, h: 20 }] }, WIDE)
      .map(w => [w.type, w.opts])).toEqual([[SCREENS, undefined], [RESULTS, { rows: 'cards' }], [WHY, undefined]])
  })
})
