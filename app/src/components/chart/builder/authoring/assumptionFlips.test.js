// G5 — the flips off the wire, the readings sent back, and the one rule that decides whether a pressed flip asks:
// two readings are asked about only when they DRAW differently on the member's bars; a reading that cannot be computed
// is never called "the same".
import { describe, it, expect } from 'vitest'
import { flipsOf, readingsBody, compareReadings, sparkPath, firstDrawn, FLIP_LIMITS } from './assumptionFlips'
import { converseBody } from './converseClient'
import { newAuthoringState } from './authoringState'

const choice = (label, message, extra = {}) => ({ label, message, ...extra })

describe('flipsOf — untrusted, shape and size only', () => {
  it('keeps well-formed flips and choices, and drops the rest', () => {
    const got = flipsOf({ flips: [
      { id: 'term:adr_percent', about: 'ADR %: yours, 20', choices: [choice("Use UCT's (21 bars)", 'plot the ADR', { readings: { adr_percent: 'house', 'bad key': 'house', x: 'mine' } })] },
      { id: 'q:benchmark', about: 'Benchmark', choices: [choice('', 'x'), choice('Use QQQ', ''), choice('Use IWM', 'm'.repeat(FLIP_LIMITS.maxMessage + 1))] },
      { id: 7, about: 'x', choices: [choice('a', 'b')] },
      null,
    ] })
    expect(got).toEqual([{ id: 'term:adr_percent', about: 'ADR %: yours, 20',
      choices: [{ label: "Use UCT's (21 bars)", message: 'plot the ADR', readings: { adr_percent: 'house' } }] }])
    expect(flipsOf({})).toEqual([])
    expect(flipsOf({ flips: 'x' })).toEqual([])
  })

  it('caps the flips and the choices', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ id: `q:${i}`, about: 'a',
      choices: Array.from({ length: 9 }, (__, j) => choice(`c${j}`, `m${j}`)) }))
    const got = flipsOf({ flips: many })
    expect(got).toHaveLength(FLIP_LIMITS.maxFlips)
    expect(got[0].choices).toHaveLength(FLIP_LIMITS.maxChoices)
  })
})

describe('readings — sent only when a flip asks for UCT\'s', () => {
  it('readingsBody keeps the one value', () => {
    expect(readingsBody({ adr_percent: 'house', vcp: 'mine' })).toEqual({ adr_percent: 'house' })
    expect(readingsBody(null)).toBeNull()
    expect(readingsBody({ x: 'mine' })).toBeNull()
  })
  it('the request body carries them, and omits them otherwise', () => {
    const state = newAuthoringState()
    expect(converseBody({ message: 'plot the ADR', state, readings: { adr_percent: 'house' } }).readings).toEqual({ adr_percent: 'house' })
    expect('readings' in converseBody({ message: 'plot the ADR', state })).toBe(false)
  })
})

describe('compareReadings — ask only when the pictures differ', () => {
  const bars = [{ t: 1 }, { t: 2 }, { t: 3 }]
  const byDef = (table) => (def) => ({ outputs: table[def.id] })
  it('the same values on every bar: nothing to ask', () => {
    const compute = byDef({ a: [{ key: 'x', values: [1, NaN, 3] }], b: [{ key: 'x', values: [1, NaN, 3 + 1e-12] }] })
    expect(compareReadings(compute, { id: 'a' }, { id: 'b' }, { bars }).status).toBe('same')
  })
  it('one bar different, a gap filled, or another output: they differ', () => {
    expect(compareReadings(byDef({ a: [{ key: 'x', values: [1, 2, 3] }], b: [{ key: 'x', values: [1, 2, 4] }] }), { id: 'a' }, { id: 'b' }, { bars }).status).toBe('differ')
    expect(compareReadings(byDef({ a: [{ key: 'x', values: [1, NaN, 3] }], b: [{ key: 'x', values: [1, 2, 3] }] }), { id: 'a' }, { id: 'b' }, { bars }).status).toBe('differ')
    expect(compareReadings(byDef({ a: [{ key: 'x', values: [1] }], b: [{ key: 'y', values: [1] }] }), { id: 'a' }, { id: 'b' }, { bars }).status).toBe('differ')
  })
  it('a reading that cannot be computed is never "the same", and says why', () => {
    const refused = () => ({ outputs: null, refusal: { message: 'the engine is not switched on here' } })
    expect(compareReadings(refused, { id: 'a' }, { id: 'b' }, { bars })).toEqual({ status: 'unavailable', reason: 'the engine is not switched on here' })
    const boom = () => { throw new Error('boom') }
    expect(compareReadings(boom, { id: 'a' }, { id: 'b' }, { bars }).status).toBe('unavailable')
    expect(compareReadings(null, { id: 'a' }, { id: 'b' }, { bars }).status).toBe('unavailable')
    expect(compareReadings(() => ({ outputs: [] }), { id: 'a' }, { id: 'b' }, { bars: [] }).status).toBe('unavailable')
  })
})

describe('the small picture', () => {
  it('draws the finite values and breaks at a gap', () => {
    const d = sparkPath([1, 2, NaN, 4], { w: 30, h: 10 })
    expect(d.match(/M/g)).toHaveLength(2)
    expect(sparkPath([NaN, NaN])).toBe('')
  })
  it('the first output with a value is the one drawn', () => {
    expect(firstDrawn([{ key: 'a', values: [NaN] }, { key: 'b', values: [1] }]).key).toBe('b')
    expect(firstDrawn([])).toBeNull()
  })
})
