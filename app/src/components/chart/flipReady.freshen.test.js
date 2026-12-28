// @vitest-environment node
// (2026-12-28, the press profile, design A) THE FRESHENER'S DOOR (flipReady.js setFlipFreshen / flipFreshenWould / flipFreshen):
// one per member (the token its chart paints under), set by its useDoubleBuffer, asked by the group's decision.
//   R1 no freshener: would is false and run is false (a member without a double buffer is never freshened)
//   R2 would passes 'swap' and 'freshen' through and nothing else; run answers true only for a strict true
//   R3 a throw in either is a no
//   R4 null takes it away; a half-made api is not registered; a member that is no object is ignored
//   R5 (the second review of #6671) the press's KIND is handed to run as the host said it; none said: null
//   R6 (E1) the cost door: a number of ms from `cost`, or null (no freshener, no `cost`, no sample yet, a throw, a nonsense)
import { describe, it, expect } from 'vitest'
import { setFlipFreshen, flipFreshenWould, flipFreshen, flipFreshenCost } from './flipReady'

describe('flipReady: the freshener door', () => {
  it('R1 no freshener registered: no', () => {
    const m = {}
    expect(flipFreshenWould(m, 'AAA')).toBe(false)
    expect(flipFreshen(m, 'AAA')).toBe(false)
    expect(flipFreshenWould(null, 'AAA')).toBe(false)
    expect(flipFreshen(m, '')).toBe(false)
  })

  it('R2 would passes swap and freshen through, nothing else; run is true only for true', () => {
    const m = {}
    const asked = []
    let answer = 'freshen'
    let ran = true
    setFlipFreshen(m, { would: (s) => { asked.push(`would ${s}`); return answer }, run: (s) => { asked.push(`run ${s}`); return ran } })
    expect(flipFreshenWould(m, 'AAA')).toBe('freshen')
    answer = 'swap'
    expect(flipFreshenWould(m, 'AAA')).toBe('swap')
    for (const other of [true, 'flip', 1, null, undefined, 'stale']) { answer = other; expect(flipFreshenWould(m, 'AAA'), String(other)).toBe(false) }
    expect(asked.filter((a) => a.startsWith('run')), 'the question ran the freshen').toEqual([])
    expect(flipFreshen(m, 'BBB')).toBe(true)
    for (const other of [1, 'yes', null, undefined, false]) { ran = other; expect(flipFreshen(m, 'BBB'), String(other)).toBe(false) }
    expect(asked.filter((a) => a.startsWith('run')).length).toBe(6)
    expect(flipFreshenWould({}, 'AAA'), 'another member answered').toBe(false)
  })

  it('R3 a throw is a no', () => {
    const m = {}
    setFlipFreshen(m, { would: () => { throw new Error('x') }, run: () => { throw new Error('y') } })
    expect(flipFreshenWould(m, 'AAA')).toBe(false)
    expect(flipFreshen(m, 'AAA')).toBe(false)
  })

  it('R4 null takes it away; a half-made api is not registered', () => {
    const m = {}
    setFlipFreshen(m, { would: () => 'freshen', run: () => true })
    expect(flipFreshenWould(m, 'AAA')).toBe('freshen')
    setFlipFreshen(m, null)
    expect(flipFreshenWould(m, 'AAA')).toBe(false)
    expect(flipFreshen(m, 'AAA')).toBe(false)
    setFlipFreshen(m, { would: () => 'freshen' })
    expect(flipFreshenWould(m, 'AAA'), 'registered without a run').toBe(false)
    setFlipFreshen('x', { would: () => 'freshen', run: () => true })
    expect(flipFreshenWould('x', 'AAA')).toBe(false)
  })

  it('R5 the press kind is handed to run', () => {
    const m = {}
    const got = []
    setFlipFreshen(m, { would: () => 'freshen', run: (s, kind) => { got.push([s, kind]); return true } })
    expect(flipFreshen(m, 'AAA', 'arrow')).toBe(true)
    expect(flipFreshen(m, 'AAA')).toBe(true)
    expect(got).toEqual([['AAA', 'arrow'], ['AAA', null]])
  })

  // ── E1 (the second review of #6671): the press pays the sum ──
  it('R6 the cost door: a number of ms, or null', () => {
    const m = {}
    expect(flipFreshenCost(m, 'AAA'), 'no freshener').toBe(null)
    setFlipFreshen(m, { would: () => 'freshen', run: () => true })
    expect(flipFreshenCost(m, 'AAA'), 'a freshener that names no cost').toBe(null)
    let c = 12.5
    setFlipFreshen(m, { would: () => 'freshen', run: () => true, cost: () => c })
    expect(flipFreshenCost(m, 'AAA')).toBe(12.5)
    c = 0
    expect(flipFreshenCost(m, 'AAA'), 'nothing is a cost too').toBe(0)
    for (const other of [null, undefined, NaN, -1, Infinity, '12', true]) { c = other; expect(flipFreshenCost(m, 'AAA'), String(other)).toBe(null) }
    setFlipFreshen(m, { would: () => 'freshen', run: () => true, cost: () => { throw new Error('x') } })
    expect(flipFreshenCost(m, 'AAA'), 'a throw').toBe(null)
    expect(flipFreshenCost(null, 'AAA')).toBe(null)
  })
  // ── (end of E1) ──
})
