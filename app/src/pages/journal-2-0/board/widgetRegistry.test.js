import { describe, expect, it, vi } from 'vitest'
import { GROUPS, RANGE_KEYS, TYPES, WIDGET_LIST, cardFor, cardOf, ownRangeOf, searchWidgets, widgetDef, widgetTitle } from './widgetRegistry'
import { COLS, MAX_ID } from './boardModel'
import { BOARD_DATA_KEY } from './useBoardData'
import { isJournalDataKey } from '../lib/invalidateJournal'

describe('the journal widget list', () => {
  it('holds real widgets, each one of a kind and each in a known group', () => {
    expect(WIDGET_LIST.length).toBeGreaterThanOrEqual(40)
    expect(new Set(WIDGET_LIST.map(w => w.id)).size).toBe(WIDGET_LIST.length)
    for (const w of WIDGET_LIST) {
      expect(GROUPS).toContain(w.group)
      expect(w.id.length).toBeLessThanOrEqual(MAX_ID)
      expect(TYPES[w.id].w).toBeLessThanOrEqual(COLS)
      expect([w.plan?.source, w.part, w.strip].filter(Boolean), w.id).toHaveLength(1)
    }
  })
  it('finds a widget by name, group or a word from its description', () => {
    expect(searchWidgets('win rate').map(w => w.id)).toContain('win-rate')
    expect(searchWidgets('RISK').every(w => /risk/i.test(`${w.name} ${w.group} ${w.blurb}`))).toBe(true)
    expect(searchWidgets('zzzz')).toEqual([])
    expect(searchWidgets('  ')).toBe(WIDGET_LIST)
  })
  it('names a widget by its own title first', () => {
    expect(widgetTitle({ type: 'win-rate' })).toBe('Win rate')
    expect(widgetTitle({ type: 'win-rate', title: 'Mine' })).toBe('Mine')
    expect(widgetTitle({ type: 'from-the-future' })).toBe('Widget')
  })
})

describe('what a widget asks the engine for', () => {
  const board = { range: 'last_30d', accountId: 'acc-1', scope: { sides: ['Long'] } }
  it('follows the board\'s range, account and filter bar', () => {
    expect(cardFor({ id: 'w-1', type: 'net-pnl' }, board)).toEqual({
      key: 'w-1', def: expect.objectContaining({ source: 'closed_trades' }),
      settings: { range: { token: 'last_30d' }, accountId: 'acc-1', scope: { sides: ['Long'] } },
    })
  })
  it('keeps a range of its own when the widget is set to one', () => {
    expect(cardFor({ id: 'w-1', type: 'net-pnl', opts: { range: 'ytd' } }, board).settings.range).toEqual({ token: 'ytd' })
    expect(cardFor({ id: 'w-1', type: 'net-pnl', opts: { range: 'nonsense' } }, board).settings.range).toEqual({ token: 'last_30d' })
  })
  it('days kept from what the widget showed before are not sent while it shows something with days of its own', () => {
    const was = { id: 'w-1', opts: { range: 'ytd' } }
    const own = WIDGET_LIST.find(w => w.ownRange && w.plan)
    expect(ownRangeOf({ ...was, type: own.id })).toBeNull()
    expect('range' in cardFor({ ...was, type: own.id }, board).settings, own.id).toBe(false)
    expect(cardFor({ ...was, type: 'net-pnl' }, board).settings.range).toEqual({ token: 'ytd' })      // and they are back with it
  })
  it('two days of the member\'s own go to the engine as two days: without the last they end today, and none ends before it begins', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T02:00:00Z') })      // 9 pm in New York, the day before
    try {
      const asks = range => cardFor({ id: 'w-1', type: 'net-pnl' }, { ...board, range }).settings.range
      expect(asks('2026-03-01..2026-03-31')).toEqual({ from: '2026-03-01', to: '2026-03-31' })
      expect(asks('2026-03-01..')).toEqual({ from: '2026-03-01', to: '2026-12-31' })
      expect(asks('..2026-03-31')).toEqual({ from: null, to: '2026-03-31' })
      expect(asks('2027-02-01..')).toEqual({ from: '2027-02-01', to: '2027-02-01' })
      expect(cardFor({ id: 'w-1', type: 'net-pnl', opts: { range: '2026-03-01..2026-03-31' } }, board).settings.range, 'a widget alone has only those with a name').toEqual({ token: 'last_30d' })
    } finally { vi.useRealTimers() }
  })
  it('never sends the board\'s range to a widget that has none of its own to follow', () => {
    const own = WIDGET_LIST.filter(w => w.ownRange)
    expect(own.length).toBeGreaterThan(0)
    for (const w of own.filter(o => o.plan)) expect('range' in cardFor({ id: 'w-1', type: w.id }, board).settings).toBe(false)
  })
  it('sends nothing it was not given, and no card for a type it does not know', () => {
    expect(cardFor({ id: 'w-1', type: 'net-pnl' }, { range: 'bad', scope: {} }).settings).toEqual({})
    expect(cardFor({ id: 'w-1', type: 'from-the-future' }, board)).toBeNull()
  })
  it('a widget just turned into another waits for its own answer, never drawing the last one\'s under its new name', () => {
    const was = { key: 'w-1', payload: { view: 'bar' }, asked: JSON.stringify(widgetDef('setup-net').plan) }
    expect(cardOf({ 'w-1': was }, { id: 'w-1', type: 'setup-net' })).toBe(was)
    expect(cardOf({ 'w-1': was }, { id: 'w-1', type: 'setup-win-rate' })).toBeUndefined()
    const unsaid = { key: 'w-1', payload: { view: 'bar' } }          // an answer that does not say what it is for is taken as it is
    expect(cardOf({ 'w-1': unsaid }, { id: 'w-1', type: 'setup-net' })).toBe(unsaid)
  })
  it('offers only ranges the catalogue itself uses or the engine names', () => {
    for (const w of WIDGET_LIST.filter(o => o.plan)) expect(RANGE_KEYS).toContain(w.plan.range.token)
  })
})

describe('a board and the journal change signal', () => {
  it('reloads when the journal changes: its key is one the signal refreshes', () => {
    expect(isJournalDataKey([BOARD_DATA_KEY, '[]'])).toBe(true)
  })
})
