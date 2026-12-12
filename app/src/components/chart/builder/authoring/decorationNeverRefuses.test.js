// ⛔ (2026-12-12; picture R13 refused in 4 of 6 runs, stats_table-022/-024) A NOTE OR A LOOK THAT DRAWS NOTHING NEVER COSTS THE BUILD.
import { describe, expect, it } from 'vitest'
import { applyPatch } from './applyPatch'

const CLOSE = { type: 'series', name: 'close' }
const num = (value) => ({ type: 'num', value })
const call = (name, ...args) => ({ type: 'call', name, args })
const op = (name, ...args) => ({ type: 'op', name, args })
const SMA = call('sma', CLOSE, num(20))
const BB = op('+', SMA, op('*', num(2), call('stdev', CLOSE, num(20))))          // stored as bbUpper(close, 20, 2)
const env = (outputs, assumptions = [], more = []) => ({ contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', assumptions,
  ops: [{ op: 'create', name: 'Squeeze', placement: 'price', primary: outputs[0].key, outputs }, ...more] })
const run = (...a) => applyPatch(null, env(...a), { gateCtx: { symbol: 'AAPL', tf: 'D' } })

describe('a note', () => {
  it('THE FINDING: the recorded pointer is followed to the number it meant', () => {
    const r = run([{ key: 'bb_upper', tree: BB }], [{ slot: 'bb_upper#1.0', text: 'Bollinger multiple 2' }, { slot: 'bb_upper#1.1.1', text: 'Length 20' }])
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    expect(r.assumptions.slice(0, 2)).toMatchObject([{ slot: 'bb_upper#2', value: 2, text: 'Bollinger multiple 2' }, { slot: 'bb_upper#1', value: 20, text: 'Length 20' }])
    expect(r.mended).toEqual(['assumption:unknown-slot'])
  })
  it('one that names no certain number keeps its words; one that names no line keeps them too', () => {
    const two = call('sma', call('sma', CLOSE, num(5)), num(5))
    const r = run([{ key: 'a', tree: op('-', two, BB) }], [{ slot: 'a#9.9', text: 'A guess' }, { output: 'ghost', text: 'About nothing' }, { slot: 'ghost#1', text: 'Nor this' }])
    expect(r.status).toBe('applied')
    expect(r.assumptions.slice(0, 3)).toEqual([{ output: 'a', text: 'A guess', source: 'model' }, { text: 'About nothing', source: 'model' }, { text: 'Nor this', source: 'model' }])
  })
  it('CONTROL: a right pointer is untouched and nothing is counted', () => {
    const r = run([{ key: 'm', tree: SMA }], [{ slot: 'm#1', text: 'Length' }])
    expect(r.assumptions[0]).toMatchObject({ slot: 'm#1', value: 20 })
    expect(r.mended).toEqual([])
  })
})

describe('a look that draws nothing', () => {
  it.each([['breaks', { breaks: true }], ['lineStyle', { lineStyle: 'dashed' }]])('%s on a histogram is dropped, the rest of the op stands', (f, look) => {
    const r = run([{ key: 'h', tree: SMA }], [], [{ op: 'set_style', output: 'h', style: 'histogram', color: '#089981', ...look }])
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    expect(r.definition.plots[0].style).toBe('histogram')
    expect(JSON.stringify(r.definition)).toContain('#089981')
    expect(r.mended).toHaveLength(1)
  })
  it('a strip on the zero line may be coloured by state (state_machine-013, refused 6 of 6)', () => {
    const on = op('>', CLOSE, SMA)
    const states = [{ op: 'set_style', output: 's', width: 4 }, { op: 'set_color_states', output: 's', states: [{ color: '#FFEB3B', when: on }], otherwise: '#787B86' }]
    for (const level of [0, 1]) {
      const r = run([{ key: 's', tree: num(level) }], [], states)
      expect(r.status, JSON.stringify(r.errors)).toBe('applied')
      expect(r.definition.plots[0].colorMode).toBeTruthy()
    }
    // CONTROL: a real yes/no has no line to colour
    expect(run([{ key: 's', tree: on }], [], [states[1]]).errors[0].code).toBe('color:condition-output')
  })
  it('CONTROL: a real fault is still refused', () => {
    expect(run([{ key: 'h', tree: SMA }], [], [{ op: 'set_marker', output: 'ghost' }]).status).toBe('refused')
  })
})
