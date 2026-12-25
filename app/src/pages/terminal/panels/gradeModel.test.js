import { describe, it, expect } from 'vitest'
import { gradeChecks, sourceWords } from './gradeModel'

const PLAN = {
  status: 'trigger', trigger: { price: 110, state: 'waiting' }, room: { price: 121, vs_stop: 3.14 }, room_note: null, stop_note: null,
  stops: [{ kind: 'tight', price: 106.5, pct: 3.18, atr: 0.8, over_atr: false }, { kind: 'structure', price: 104, pct: 5.5 }],
}
const at = (plan, regime = 'GREEN', earnings) => gradeChecks({ plan: { ...PLAN, ...plan }, context: { earnings } }, regime)
const state = (r, key) => r.checks.find((c) => c.key === key)?.state

describe('gradeChecks', () => {
  it('passes every check on a tight, open setup in a green market', () => {
    const r = at({}, 'GREEN', { sessions: 20 })
    expect(r).toMatchObject({ live: true, passed: 5, total: 5 })
    const text = r.checks.map((c) => c.text).join(' ')
    for (const s of ['$110.00', '$106.50', '3.2% below the trigger', '$121.00', '3.1 times the risk', '20 trading days']) expect(text).toContain(s)
  })
  it('fails a wide stop, thin room and a red market, and flags near earnings', () => {
    const r = at({ stops: [{ ...PLAN.stops[0], over_atr: true }], room: { price: 111, vs_stop: 0.3, warn: true } }, 'RED', { sessions: 1 })
    expect([state(r, 'stop'), state(r, 'room'), state(r, 'market'), state(r, 'earnings')]).toEqual(['fail', 'fail', 'fail', 'caution'])
    expect(r).toMatchObject({ passed: 1, total: 5 })
    expect(r.checks.at(-1).text).toBe('Earnings are 1 trading day away.')
  })
  it('no trigger: says so, and lists no stop or room it was not given', () => {
    const r = at({ status: 'no trigger', trigger: null, stops: [], room: null, note: 'no trigger' }, 'YELLOW')
    expect(r.live).toBe(false)
    expect(r.checks.map((c) => [c.key, c.state])).toEqual([['trigger', 'fail'], ['market', 'caution']])
  })
  it('no valid stop is a fail, never a silent pass; no marked resistance is a pass', () => {
    expect(state(at({ stops: [], stop_note: 'no valid stop', room: null, room_note: 'no marked resistance overhead' }), 'stop')).toBe('fail')
    expect(state(at({ stops: [], stop_note: 'no valid stop', room: null, room_note: 'no marked resistance overhead' }), 'room')).toBeUndefined()
    expect(state(at({ room: null, room_note: 'no marked resistance overhead' }), 'room')).toBe('pass')
  })
  it('an unknown regime or a payload with no plan adds nothing', () => {
    expect(state(at({}, null), 'market')).toBeUndefined()
    expect(gradeChecks({ context: {} }, 'GREEN')).toBeNull()
    expect(gradeChecks(null, 'GREEN')).toBeNull()
  })
})

describe('sourceWords', () => {
  it('names no function of ours, and shows a source it does not know as sent', () => {
    expect(['regime classifier (YELLOW)', 'pattern engine: VCP (conf 85)', 'playbook: Kicker', 'size_a_trade (regime-scaled, 2% cap)',
      'team archive (labelled; does not change the verdict)', 'deal status (pending acquisition)'].map(sourceWords)).toEqual([
      'Market regime: YELLOW', 'Chart pattern: VCP (confidence 85 of 100)', 'Playbook: Kicker', 'Position size: smaller in a weak market, at most 2% of the account at risk',
      'Team archive (it does not change the verdict)', 'deal status (pending acquisition)'])
  })
})
