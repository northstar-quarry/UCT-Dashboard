// (2026-12-16, dev set J020: "volume is above the input volMult times (the 20-bar average of volume)") the line a member
// reads names a setting by the label its panel shows, never by the key the formula uses.
import { describe, it, expect } from 'vitest'
import { applyPatch } from './applyPatch'
import { readback } from './readback'

const GATE = { tf: 'D', symbol: 'AAPL' }
const env = (ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops })
const sma = { type: 'call', name: 'sma', args: [{ type: 'series', name: 'volume' }, { type: 'num', value: 20 }] }
const tree = { type: 'op', name: '>', args: [{ type: 'series', name: 'volume' },
  { type: 'op', name: '*', args: [{ type: 'series', name: 'volMult' }, sma] }] }
const built = (input) => {
  const r = applyPatch(null, env([{ op: 'create', name: 'High volume', placement: 'price', inputs: [input],
    outputs: [{ key: 'sig', label: 'High volume', tree }] }]), { gateCtx: GATE })
  expect(r.status, JSON.stringify(r.errors)).toBe('applied')
  return readback(r.definition, {}, GATE)
}

describe('the read-back names a setting as its panel does', () => {
  it('THE FINDING: the label, in the line the member reads', () => {
    const rb = built({ key: 'volMult', label: 'Volume multiple', default: 1.5, min: 0.1, max: 10 })
    const line = rb.lines.find((l) => l.includes('true when'))
    expect(line).toContain('your "Volume multiple" setting')
    expect(line).not.toContain('volMult')
  })
  it('CONTROL: the exact phrase kept beside the line still names the key the formula uses', () => {
    const rb = built({ key: 'volMult', label: 'Volume multiple', default: 1.5, min: 0.1, max: 10 })
    expect(rb.outputs[0].phrase).toContain('the input volMult')
  })
  it('CONTROL: a setting whose label is its key is still said as the formula says it', () => {
    const rb = built({ key: 'volMult', label: 'volMult', default: 1.5, min: 0.1, max: 10 })
    expect(rb.lines.find((l) => l.includes('true when'))).toContain('the input volMult')
  })
})
