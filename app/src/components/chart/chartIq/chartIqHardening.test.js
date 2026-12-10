// Chart IQ r15 hardening on the client: the plan card says why a trigger has no stop (H4), warns when the room is
// smaller than the risk (H13), and the earnings gap down keeps its own word (H10). SYNTHETIC payloads only.
import { describe, it, expect } from 'vitest'
import { planRows, displayLabel } from './chartIqPlan'

const base = {
  status: 'trigger', side: 'long', risk_pct: 1, max_risk_pct: 2, max_position_pct: 25,
  trigger: { price: 101, source: 'setup', label: 'Inside day high', state: 'waiting' },
  fails_below: null, stops: [], structure_note: null, stop_note: null, room: null, room_note: null,
}

describe('r15 plan card', () => {
  it('a trigger without a valid stop says why and shows no size (H4)', () => {
    const rows = planRows({ ...base, stop_note: 'no valid stop: the nearest low is within noise of the trigger' }, 1).rows
    expect(rows.map((r) => r.k)).toEqual(['Trigger', 'Stop'])
    expect(rows[1].note).toMatch(/no valid stop/)
    expect(rows[1].warn).toMatch(/no size/)
    expect(rows.some((r) => r.k.startsWith('Size'))).toBe(false)
  })
  it('a room smaller than the tight-stop risk is warned, a larger one is not (H13)', () => {
    const stop = { kind: 'tight', price: 97, pct: 3.96, atr: 1.9, why: "the day's low", position_pct: 25 }
    const short = planRows({ ...base, stops: [stop], room: { price: 102, pct: 0.99, vs_stop: 0.25, why: 'resistance 102.00', warn: true },
      room_note: 'the room to the first resistance is smaller than the tight-stop risk' }, 1).rows
    expect(short.find((r) => r.k === 'Room').warn).toMatch(/smaller than the tight-stop risk/)
    const wide = planRows({ ...base, stops: [stop], room: { price: 110, pct: 8.9, vs_stop: 2.25, why: 'resistance 110.00' } }, 1).rows
    expect(wide.find((r) => r.k === 'Room').warn).toBeNull()
  })
})

describe('r15 gap words', () => {
  it('an old EP label on an earnings gap down reads "ER gap down" (H10)', () => {
    expect(displayLabel({ label: 'EP', role: 'bear', detail: { tag_text: 'ER gap down' } })).toBe('ER gap down')
    expect(displayLabel({ label: 'EP', role: 'bull', detail: { tag_text: 'ER Gapper' } })).toBe('ER Gapper')
  })
})

describe('r15 H7: a higher level never hides a mark', () => {
  it('a yield resolves only against a mark at the same or a lower level (compose._yields agrees)', async () => {
    const { selectMarks } = await import('./chartIqPlan')
    const line = { id: 'trend:a', area: 'trend', type: 'line', role: 'resistance', label: 'Resistance line', priority: 50,
      yields_to: [], pts: [{ d: '2025-03-13', p: 103 }, { d: '2025-05-01', p: 102 }], detail: {} }
    const box = { id: 'pattern:base:b', area: 'pattern', type: 'box', role: 'bull', label: 'Flat base 7w', priority: 95,
      yields_to: ['trend:a'], pts: [{ d: '2025-03-27', p: 102 }, { d: '2025-06-01', p: 102 }], detail: { current: true }, sens: 1 }
    const pay = (lineSens) => ({ areas: { sr: [], trend: [{ ...line, sens: lineSens }], pattern: [box], candle: [], cycle: [], gap: [] },
      bars: [{ t: '2025-06-02', o: 100, h: 101, l: 99, c: 100 }] })
    const on = (lv) => ({ sr: lv, trend: lv, pattern: lv, gap: lv, candle: 0, cycle: 0 })
    const hidden = (p, lv) => selectMarks(p, on(lv)).find((x) => x.m.id === box.id)
    expect(hidden(pay(2), 2).textHidden || hidden(pay(2), 2).geomHidden).toBe(false)
    expect(hidden(pay(1), 2).textHidden || hidden(pay(1), 2).geomHidden).toBe(true)
  })
})
