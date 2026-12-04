import { describe, it, expect } from 'vitest'
import {
  DEFAULT_RAIL, MAX_RAIL_ITEMS, RAIL_STORAGE_KEY, sanitizeRail, sanitizeRails, loadRails, saveRails, railOf, setRail,
  moveRail, copyRail, dropRail, toCustom, sortRows,
} from './todayRail'
import { DEFAULT_MODULES } from './moduleStack'

const memStore = () => {
  const m = new Map()
  return { _m: m, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }
}

describe('todayRail', () => {
  it('defaults to linked rows in chart order', () => {
    expect(railOf({}, 'Default')).toEqual(DEFAULT_RAIL)
    expect(DEFAULT_RAIL).toMatchObject({ mode: 'linked', sort: 'order', items: [] })
  })

  it('a stored rail is made safe: known measures, a published universe, no chart settings, capped', () => {
    const r = sanitizeRail({
      mode: 'custom', sort: 'move',
      items: [
        { id: 'adv_dec', universe: 'nasdaq', title: 'x', opts: { grid: false } },
        { id: 'nope' },
        { id: 'breadth_score', universe: 'nyse' },   // Health is UCT only: the universe is dropped
        'pct_above_50sma',
        { id: 'adv_decline' },                        // the retired "Net advancers" becomes the merged card
      ],
    })
    expect(r).toEqual({
      mode: 'custom', sort: 'move',
      items: [{ id: 'adv_dec', universe: 'nasdaq' }, { id: 'breadth_score' }, { id: 'pct_above_50sma' }, { id: 'adv_dec' }],
      modules: DEFAULT_MODULES,
    })
    expect(sanitizeRail({ mode: 'weird', sort: 1, items: 'x' })).toEqual({ mode: 'linked', sort: 'order', items: [], modules: DEFAULT_MODULES })
    const many = sanitizeRail({ items: Array.from({ length: 30 }, () => ({ id: 'adv_dec' })) })
    expect(many.items).toHaveLength(MAX_RAIL_ITEMS)
    expect(sanitizeRails([1, 2])).toEqual({})
  })

  it('round-trips through storage, and survives garbage', () => {
    const st = memStore()
    saveRails(setRail({}, 'Default', { mode: 'custom', items: [{ id: 'adv_dec' }] }), st)
    expect(loadRails(st)).toEqual({ Default: { mode: 'custom', sort: 'order', items: [{ id: 'adv_dec' }], modules: DEFAULT_MODULES } })
    st.setItem(RAIL_STORAGE_KEY, '{nope')
    expect(loadRails(st)).toEqual({})
  })

  it('a layout\'s rail moves, copies and goes with it', () => {
    const s = { Mine: { mode: 'custom', sort: 'order', items: [] } }
    expect(moveRail(s, 'Mine', 'Ours')).toEqual({ Ours: s.Mine })
    expect(copyRail(s, 'Mine', 'Mine copy')).toEqual({ Mine: s.Mine, 'Mine copy': s.Mine })
    expect(dropRail(s, 'Mine')).toEqual({})
    expect(moveRail(s, 'Gone', 'X')).toBe(s)
  })

  it('the first switch to custom starts from the charts\' measures; a kept list is not replaced', () => {
    const panels = [{ id: 'adv_dec', universe: 'nyse', title: 'T', opts: { grid: false } }, { id: 'highs_lows' }]
    expect(toCustom(DEFAULT_RAIL, panels)).toEqual({ mode: 'custom', sort: 'order', items: [{ id: 'adv_dec', universe: 'nyse' }, { id: 'highs_lows' }], modules: DEFAULT_MODULES })
    const kept = { mode: 'linked', sort: 'move', items: [{ id: 'pct_above_5sma' }] }
    expect(toCustom(kept, panels).items).toEqual([{ id: 'pct_above_5sma' }])
  })

  it('biggest move sorts by the size of the move in typical days, unmeasured rows last, ties in order', () => {
    const e = (k, days) => ({ k, m: days == null ? null : { scale: { days } } })
    const rows = [e('a', 0.5), e('b', -2), e('c', null), e('d', 2), e('f', 1)]
    expect(sortRows(rows, 'move').map(r => r.k)).toEqual(['b', 'd', 'f', 'a', 'c'])
    expect(sortRows(rows, 'order')).toBe(rows)
  })
})
