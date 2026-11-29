// ⭐⭐ (2026-11-29, hidden set H38) a marker label that shows another output's value, through the member path.
import { describe, it, expect } from 'vitest'
import { applyPatch } from './applyPatch'
import { validateUserDefinitions } from '../../engine/nativeRegistry'

const close = { type: 'series', name: 'close' }
const volume = { type: 'series', name: 'volume' }
const big = { type: 'op', name: '>', args: [volume, { type: 'call', name: 'sma', args: [volume, { type: 'num', value: 50 }] }] }
const env = (ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops })
const create = { op: 'create', name: 'Big volume', placement: 'price', outputs: [
  { key: 'big', label: 'Big volume', tree: big }, { key: 'vol', label: 'Volume', tree: volume }] }

describe('set_marker textFrom', () => {
  it('⭐ a yes/no marker writes another output\'s value, that output hidden, and the definition validates', () => {
    const r = applyPatch(null, env([create,
      { op: 'set_marker', output: 'big', shape: 'arrowDown', position: 'aboveBar', textFrom: 'vol' },
      { op: 'set_style', output: 'vol', hidden: true }]), { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    const plot = r.definition.plots.find((p) => p.key === 'big')
    expect(plot.marker).toMatchObject({ shape: 'arrowDown', position: 'aboveBar', textFrom: 'vol' })
    expect(r.definition.plots.find((p) => p.key === 'vol').hidden).toBe(true)
    expect(validateUserDefinitions([r.definition]).errors).toEqual([])
  })
  it('⛔ a label that reads its own yes/no, or an output that does not exist, is refused by name', () => {
    const own = applyPatch(null, env([create, { op: 'set_marker', output: 'big', shape: 'circle', textFrom: 'big' }]),
      { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(own.status).toBe('refused')
    expect(own.errors.map((e) => e.code)).toContain('marker:text-from')
    const none = applyPatch(null, env([create, { op: 'set_marker', output: 'big', shape: 'circle', textFrom: 'nope' }]),
      { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(none.status).toBe('refused')
  })
  it('the close is still a plain marker without textFrom', () => {
    const r = applyPatch(null, env([{ op: 'create', name: 'x', placement: 'price', outputs: [{ key: 'up', label: 'Up', tree:
      { type: 'op', name: '>', args: [close, { type: 'offset', value: 1, args: [close] }] } }] },
    { op: 'set_marker', output: 'up', shape: 'circle' }]), { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    expect(r.status, JSON.stringify(r.errors)).toBe('applied')
    expect(r.definition.plots[0].marker.textFrom).toBeUndefined()
  })
})
