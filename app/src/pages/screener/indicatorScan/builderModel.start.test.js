// (2026-12-29) the builder's starting point for an indicator handed over from a chart
import { describe, it, expect } from 'vitest'
import { startInitial } from './builderModel'

const INDICATORS = [
  { defId: 'u_aaaaaaaaaaaa', name: 'My RSI', outputs: [{ key: 'rsi', label: 'RSI' }, { key: 'signal', label: 'Signal' }] },
  { defId: 'u_cccccccccccc', name: 'Nothing to read', outputs: [] },
]

describe('startInitial', () => {
  it('a saved scan\'s shape: this indicator, one condition on its FIRST output, no rule yet', () => {
    expect(startInitial('u_aaaaaaaaaaaa', INDICATORS)).toEqual({ def_id: 'u_aaaaaaaaaaaa', conditions: [{ output: 'rsi' }] })
  })
  it('⛔ null until the indicators are known, for one they do not hold, for one with no output, and for no id', () => {
    expect(startInitial('u_aaaaaaaaaaaa', null)).toBeNull()
    expect(startInitial('u_bbbbbbbbbbbb', INDICATORS)).toBeNull()
    expect(startInitial('u_cccccccccccc', INDICATORS)).toBeNull()
    expect(startInitial(null, INDICATORS)).toBeNull()
    expect(startInitial('', INDICATORS)).toBeNull()
  })
})
