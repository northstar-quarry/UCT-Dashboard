import { describe, expect, it } from 'vitest'
import { sanitize } from './boardModel'
import { PRESETS } from './presets'
import catalogue from './catalogue.json'
import { kindOfType } from './families'
import { GROUPS, RETIRED, TYPES, WIDGET_LIST, searchWidgets, shelfOf, widgetDef } from './widgetRegistry'

const CTX = { presets: PRESETS, types: TYPES, retired: RETIRED }
const W = (n, type, x, y, w, h, more) => ({ id: `w-${n}`, type, x, y, w, h, ...more })
const board = (widgets, more) => sanitize({ boards: [{ id: 'b-1', name: 'Mine', changed: true, widgets, ...more }] }, CTX).boards[0]
const shape = b => b.widgets.map(w => [w.type, w.x, w.y, w.w, w.h])

describe('a widget the board no longer has', () => {
  it('is gone from the list and has a replacement that is in it', () => {
    for (const [was, now] of Object.entries(RETIRED)) {
      expect(widgetDef(was)).toBeNull()
      expect(widgetDef(now)).toBeTruthy()
      expect(PRESETS.some(p => p.widgets.some(w => w.type === was))).toBe(false)
    }
  })
  it('becomes its replacement where it sat, once for several, keeping the name the member gave it', () => {
    const b = board([W(1, 'open-risk', 0, 0, 4, 3, { title: 'What I risk' }), W(2, 'open-pnl', 4, 0, 4, 3), W(3, 'net-pnl', 8, 0, 4, 3)])
    expect(shape(b)).toEqual([['open-summary', 0, 0, 4, 3], ['net-pnl', 8, 0, 4, 3]])
    expect(b.widgets[0]).toMatchObject({ id: 'w-1', title: 'What I risk' })
  })
  it('is left off a board that already shows the open book, which carries the same strip', () => {
    expect(shape(board([W(1, 'open-pnl', 0, 0, 4, 3), W(2, 'open-book', 0, 3, 12, 10)]))).toEqual([['open-book', 0, 0, 12, 10]])
    expect(shape(board([W(1, 'open-pnl', 0, 0, 4, 3), W(2, 'open-positions', 0, 3, 12, 9)]))).toEqual([['open-book', 0, 0, 12, 9]])
  })
  it('takes nothing else off a board: each card stays, with its own name, dates and colours, also beside one of its new kind', () => {
    const mine = { title: 'What I aim for', opts: { 'c.bg': '#101820' } }
    const b = board([W(1, 'goal', 0, 0, 4, 4, mine), W(2, 'goals', 4, 0, 4, 4), W(3, 'goal', 8, 0, 4, 4)])
    expect(shape(b)).toEqual([['goals', 0, 0, 4, 4], ['goals', 4, 0, 4, 4], ['goals', 8, 0, 4, 4]])
    expect(b.widgets[0]).toMatchObject({ id: 'w-1', ...mine })
  })
  // 2026-12-22: any untouched board follows its preset, not only one that held a retired widget. It IS the preset, and
  // the presets were laid again to fill one screen.
  it('gives an untouched board its preset as it is laid out now, and leaves a changed one alone', () => {
    const sorted = list => [...list].sort()
    const today = PRESETS.find(p => p.id === 'today')
    const old = [W(1, 'open-risk', 0, 0, 4, 3), W(2, 'open-book', 0, 3, 12, 10)]
    const now = sorted(today.widgets.map(w => [w.type, w.x, w.y, w.w, w.h]))
    const same = [W(1, 'net-pnl', 0, 0, 3, 3), W(2, 'open-book', 0, 3, 12, 10)]
    expect(sorted(shape(board(old, { preset: 'today', changed: false })))).toEqual(now)
    expect(sorted(shape(board(same, { preset: 'today', changed: false })))).toEqual(now)
    expect(shape(board(same, { preset: 'today', changed: true }))).toEqual([['net-pnl', 0, 0, 3, 3], ['open-book', 0, 3, 12, 10]])
    expect(shape(board(same, { preset: 'one-that-is-gone', changed: false }))).toEqual([['net-pnl', 0, 0, 3, 3], ['open-book', 0, 3, 12, 10]])
  })
})

// 2026-12-28: these said the same as another widget with more beside it, or with less. Turning them into that one threw a
// member's second card away, and grew a narrow card into its neighbours.
describe('a widget that is only no longer offered', () => {
  const OLD = catalogue.widgets.filter(w => w.old).map(w => w.id)
  it('stays on a board that has it, as it was, however many there are', () => {
    expect(OLD).toEqual(['expectancy-r', 'fees', 'days-traded', 'side-table', 'stop-table', 'plan-table'])
    const cards = [
      W(1, 'expectancy-r', 0, 0, 2, 2, { title: 'This month', opts: { range: 'last_30d' } }), W(2, 'expectancy-r', 2, 0, 2, 2, { opts: { range: 'ytd' } }),
      W(3, 'expectancy', 4, 0, 4, 3), W(4, 'stop-table', 0, 3, 6, 4), W(5, 'stop-use', 6, 3, 6, 4),
    ]
    const b = board(cards)
    expect(b.widgets.map(({ id, type, w, title, opts }) => ({ id, type, w, title, opts }))).toEqual(cards.map(({ id, type, w, title, opts }) => ({ id, type, w, title, opts })))
    for (const id of OLD) expect(widgetDef(id)?.plan, id).toBeTruthy()
  })
  it('is in no list, no search, no preset and no choice of a kind', () => {
    const listed = [...WIDGET_LIST.map(w => w.id), ...GROUPS.flatMap(g => shelfOf(g).flatMap(r => (r.of ? r.of.map(o => o.type) : [r.id]))), ...PRESETS.flatMap(p => p.widgets.map(w => w.type))]
    expect(OLD.filter(id => listed.includes(id) || kindOfType(id))).toEqual([])
    expect(OLD.flatMap(id => searchWidgets(widgetDef(id).name)).filter(w => OLD.includes(w.id))).toEqual([])
  })
})
