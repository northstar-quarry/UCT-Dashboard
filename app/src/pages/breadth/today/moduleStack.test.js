import { describe, it, expect } from 'vitest'
import { DEFAULT_MODULES, sanitizeModules, toggleModule, removeModule, addModule, moveModule, addable } from './moduleStack'
import { breadthFacts, ordinal, recordOf, RECORD_MEASURES, regimeModel, phaseTone } from './breadthFacts'

describe('railModules', () => {
  it('the summary and the Breadth Lab are on offer (owner 2026-12-02, 12-04); every stored stack comes back to them', () => {
    expect(DEFAULT_MODULES.map(m => m.id)).toEqual(['brief', 'lab'])
    expect(sanitizeModules(['brief'])).toBe(DEFAULT_MODULES)          // the earlier default gains the Lab
    expect(sanitizeModules(null)).toBe(DEFAULT_MODULES)
    expect(sanitizeModules(['signals', 'streaks', 'regime'])).toBe(DEFAULT_MODULES)
    expect(sanitizeModules(['brief', 'signals', 'regime'])).toBe(DEFAULT_MODULES)
    expect(sanitizeModules([])).toBe(DEFAULT_MODULES)
    expect(sanitizeModules([{ id: 'brief', collapsed: true }, 'signals'])).toEqual([{ id: 'brief', collapsed: true }])
  })
  it('collapse, remove, add, move — parked modules cannot be added', () => {
    const m = [{ id: 'brief' }]
    expect(toggleModule(m, 'brief')[0]).toEqual({ id: 'brief', collapsed: true })
    expect(removeModule(m, 'brief')).toEqual([])
    expect(addModule([], 'brief')).toEqual([{ id: 'brief' }])
    expect(addModule(m, 'signals')).toBe(m)
    expect(moveModule([{ id: 'brief' }, { id: 'x' }], 'x', -1).map(x => x.id)).toEqual(['x', 'brief'])
    expect(addable(m).map(x => x.id)).toEqual(['lab'])
    expect(addable([]).map(x => x.id)).toEqual(['brief', 'lab'])
  })
})

describe('breadthFacts', () => {
  it('ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 103].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '103rd'])
  })
  it('a record is "lowest / highest since" the last session on the other side, only past 20 sessions', () => {
    const m = RECORD_MEASURES.find(x => x.key === 'pct_above_50sma')
    const rows = [{ date: 'd0', pct_above_50sma: 30 }, ...Array.from({ length: 25 }, (_, i) => ({ date: `d${i + 1}`, pct_above_50sma: 40 })), { date: 'old', pct_above_50sma: 29 }]
    expect(recordOf(rows, m)).toMatchObject({ dir: 'low', since: 'old', sessions: 25, tone: 'loss', text: '30.0%' })
    expect(recordOf(rows.slice(0, 10), m)).toBeNull()
    // new lows: a HIGH is the bad side
    const lows = RECORD_MEASURES.find(x => x.key === 'new_52w_lows')
    const r2 = [{ date: 'a', new_52w_lows: 300 }, ...Array.from({ length: 30 }, (_, i) => ({ date: `x${i}`, new_52w_lows: 50 }))]
    expect(recordOf(r2, lows)).toMatchObject({ dir: 'high', since: null, sessions: 30, tone: 'loss' })
  })
  it('streaks need 3 sessions; the list is records first, capped', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ date: `d${i}`, advancing: i < 3 ? 1 : 5, declining: i < 3 ? 5 : 1 }))
    expect(breadthFacts(rows).map(f => f.text)).toEqual(['3rd straight session with more decliners than advancers'])
    expect(breadthFacts(rows.map(r => ({ ...r, advancing: 5, declining: 5 })))).toEqual([])
  })
  it('the regime: phases to tones, today\'s run and the one before', () => {
    expect(phaseTone('Power Trend')).toBe('up3')
    expect(phaseTone('Under Pressure')).toBe('down1')
    expect(phaseTone('something new')).toBe('flat')
    const rows = [...Array(3).fill('Correction'), ...Array(5).fill('Rally Attempt')].map((p, i) => ({ date: `d${i}`, market_phase: p }))
    const m = regimeModel(rows, 6)
    expect(m.now).toMatchObject({ phase: 'Correction', days: 3, tone: 'down2' })
    expect(m.before).toMatchObject({ phase: 'Rally Attempt', days: 5 })
    expect(m.cells.map(c => c.date)).toEqual(['d5', 'd4', 'd3', 'd2', 'd1', 'd0'])
  })
})
