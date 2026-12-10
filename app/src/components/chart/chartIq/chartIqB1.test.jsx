// Chart IQ r19 B1 (engine v6.18): facts on the chart. The fact row (trend template ticks, stage, tightness, short history),
// the breakout-day rows on the pivot / Breakout card, the pivot's dated state, Ants in the now chip, and the switches popover
// that no longer covers the plan card. SYNTHETIC payloads only.
import { describe, it, expect, beforeAll } from 'vitest'
import { render, screen } from '@testing-library/react'
import FIX from './__fixtures__/syntheticV6.json'
import ChartIqFactsRow, { factItems, templateTicks } from './ChartIqFactsRow'
import ChartIqPanel, { switchesRoom, SWITCHES_MIN_PX, KEY } from './ChartIqPanel'
import { breakoutOf, defaultAreas, nowChip } from './chartIqPlan'
import { breakoutRows, markFacts } from './chartIqMarkAlert'
import { ciqRead } from '../../../pages/terminal/panels/chartIqModel'

beforeAll(() => {
  globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} disconnect() {} }
})

const CHECKS = [
  ['c_150_200', 'Close over the 150- and 200-day', true], ['150_200', '150-day over the 200-day', true],
  ['200_rising', '200-day rising for a month', false], ['50_150_200', '50-day over the 150- and 200-day', true],
  ['c_50', 'Close over the 50-day', true], ['low_30', '30%+ over the 52-week low', true],
  ['high_25', 'Within 25% of the 52-week high', true], ['rs_70', 'RS rating 70+', null],
].map(([key, text, ok]) => ({ key, text, ok }))
const FACTS = {
  template: { checks: CHECKS, passed: 6, failed: 1, unknown: 1 },
  ants: { up: 13, of: 15, move_pct: 18.2 },
  items: [
    { key: 'template', text: 'Trend template: misses 200-day rising' },
    { key: 'stage', text: 'Stage 2 since 8/24' },
    { key: 'tight', text: '5d range 3.1%, 8th pctl of 1y' },
  ],
}
const WITH = { ...FIX, facts: FACTS }

describe('the fact row', () => {
  it('lays out the engine words, the template as 8 ticks in the engine order (never a k/8)', () => {
    render(<ChartIqFactsRow data={WITH} />)
    const row = screen.getByTestId('chart-iq-facts')
    expect(row.getAttribute('title')).toBe('Trend template: misses 200-day rising · Stage 2 since 8/24 · 5d range 3.1%, 8th pctl of 1y')
    const ticks = [...row.querySelectorAll('[data-check]')]
    expect(ticks.map((t) => t.getAttribute('data-check'))).toEqual(CHECKS.map((c) => c.key))
    expect(ticks.map((t) => t.textContent)).toEqual(['✓', '✓', '✗', '✓', '✓', '✓', '✓', '–'])
    expect(ticks[2].getAttribute('title')).toBe('200-day rising for a month: misses')
    expect(ticks[7].getAttribute('title')).toBe('RS rating 70+: not judged')
    expect(row.textContent).not.toMatch(/\d\/8|of 8|score|odds|win rate|probab/i)
    expect(row.textContent).toContain('Stage 2 since 8/24')
  })
  it('is nothing without facts, and skips a malformed item', () => {
    const { container, rerender } = render(<ChartIqFactsRow data={FIX} />)
    expect(container.innerHTML).toBe('')
    rerender(<ChartIqFactsRow data={{ ...FIX, facts: { items: [] } }} />)
    expect(container.innerHTML).toBe('')
    expect(factItems({ facts: { items: [null, { key: 'x' }, { key: 'stage', text: 'Stage 1' }] } })).toEqual([{ key: 'stage', text: 'Stage 1' }])
    expect(templateTicks([{ key: 'a', text: 'A', ok: undefined }])[0].ch).toBe('–')
  })
  it('hangs under the read with the context strip in the panel', () => {
    render(<ChartIqPanel data={WITH} layers={defaultAreas()} onLayer={() => {}} />)
    const under = screen.getByTestId('chart-iq-under')
    expect(under.contains(screen.getByTestId('chart-iq-facts'))).toBe(true)
    expect(screen.getByTestId('chart-iq-panel').contains(under)).toBe(true)
  })
  it('reaches the Terminal panel as plain lines', () => {
    const v = ciqRead(WITH)
    expect(v.facts.map((f) => f.key)).toEqual(['template', 'stage', 'tight'])
  })
  it('is in the legend', () => {
    const text = KEY.join(' ')
    for (const w of ['trend-template', '30-week', 'percentile', 'Short history', 'Ants', 'breakout day']) expect(text).toContain(w)
  })
})

describe('Ants in the now chip', () => {
  it('is said as a fact when the engine found it, and not otherwise', () => {
    expect(nowChip(WITH)).toContain('Ants: 13 of 15 days up')
    expect(nowChip(FIX)).not.toContain('Ants')
  })
})

describe('the breakout day on the pivot / Breakout card', () => {
  const BO = { d: '2026-11-24', vol_x: 2.3, close_pos: 85, gap_pct: 3.1, gapped_over: true, rs_new_high: true }
  it('reads the engine facts as rows, only those that exist', () => {
    expect(breakoutRows(BO)).toEqual([
      { k: 'Breakout day', v: 'Nov 24' }, { k: 'Volume', v: '2.3x the 50-day average' },
      { k: 'Close', v: "85% of the day's range" }, { k: 'Gap', v: 'opened over the pivot (+3.1%)' },
      { k: 'RS line', v: 'at a new high that day' }])
    const quiet = breakoutRows({ d: '2026-11-24', vol_x: null, close_pos: 40, gap_pct: -1, gapped_over: false, rs_new_high: null })
    expect(quiet.map((r) => r.k)).toEqual(['Breakout day', 'Close'])
    expect(breakoutRows(null)).toEqual([])
    expect(breakoutOf({ breakout: BO })).toBe(BO)
    expect(breakoutOf({ breakout: { d: 'x' } })).toBeNull()
  })
  it('puts the pivot state and its date on the pivot card', () => {
    const rows = markFacts({ group: 'line', m: { kind: 'pivot', price: 100, buyZone: [100, 105], breakout: BO,
      pivotState: { state: 'extended', since: '2026-12-02' } } })
    expect(rows.map((r) => r.k)).toEqual(['Price', 'Buy zone', 'State', 'Breakout day', 'Volume', 'Close', 'Gap', 'RS line'])
    expect(rows.find((r) => r.k === 'State').v).toBe('extended since Dec 2')
  })
  it('does not repeat the day on the Breakout marker', () => {
    const rows = markFacts({ group: 'marker', m: { t: '2026-11-24', breakout: BO } })
    expect(rows.filter((r) => /day/i.test(r.k)).map((r) => r.k)).toEqual(['Day'])
    expect(markFacts({ group: 'marker', m: { t: '2026-11-24' } })).toEqual([{ k: 'Day', v: 'Nov 24' }])
  })
})

describe('the switches popover and the plan card (owner: the panel covered the plan card)', () => {
  it('ends above the plan dock when there is room for it', () => {
    expect(switchesRoom(40, 400, 600)).toBe(400 - 40 - 6)
  })
  it('falls back to the chart foot, never under the minimum, when the dock leaves too little room', () => {
    expect(switchesRoom(40, 120, 600)).toBe(600 - 40 - 6)
    expect(switchesRoom(40, null, 100)).toBe(SWITCHES_MIN_PX)
    expect(switchesRoom(null, 400, 600)).toBeNull()
    expect(switchesRoom(40, null, null)).toBeNull()
  })
})
