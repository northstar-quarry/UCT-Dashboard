/** (owner 2026-12-06) custom metrics as Monitor columns: shading by rarity in their own history, formats. Synthetic. */
import { describe, it, expect } from 'vitest'
import { shadeOf, fmtFor } from './customColumns'

const hist = Array.from({ length: 200 }, (_, i) => i)          // 0 … 199

describe('a custom column is shaded by how rare its value is in its own history', () => {
  it('the top 25 / 10 / 3% read strong, the bottom weak, the middle plain', () => {
    expect(shadeOf(199, hist)).toEqual({ tone: 'bull', level: 3 })
    expect(shadeOf(182, hist)).toEqual({ tone: 'bull', level: 2 })
    expect(shadeOf(155, hist)).toEqual({ tone: 'bull', level: 1 })
    expect(shadeOf(100, hist)).toBeNull()
    expect(shadeOf(1, hist)).toEqual({ tone: 'bear', level: 3 })
  })

  it('a lower-is-better metric reads the other way, and a signed one never shades a positive red', () => {
    expect(shadeOf(199, hist, { better: 'lower' })).toEqual({ tone: 'bear', level: 3 })
    const signed = Array.from({ length: 200 }, (_, i) => i - 20)   // mostly positive history
    expect(shadeOf(-19, signed, { signedZero: true })).toEqual({ tone: 'bear', level: 3 })
    expect(shadeOf(2, signed, { signedZero: true })?.tone).not.toBe('bear')
  })

  it('too little history shades nothing', () => {
    expect(shadeOf(5, [1, 2, 3])).toBeNull()
  })
})

describe('formats', () => {
  it('reads like the built-in columns', () => {
    expect(fmtFor('pct')(56.42)).toBe('56.4')
    expect(fmtFor('count')(1234)).toBe('1,234')
    expect(fmtFor('net')(-374)).toBe('−374')
    expect(fmtFor('ratio')(1.234)).toBe('1.23')
    expect(fmtFor('median')(0.4)).toBe('+0.40')
    expect(fmtFor('pct')(null)).toBe('')
  })
})

describe('listable (owner 2026-12-08)', () => {
  it('a count / % / net of a condition lists its stocks; a median or mean does not', async () => {
    const { listable } = await import('./customColumns')
    const when = { cmp: [{ field: 'rsi_14' }, '<', { num: 30 }] }
    expect(listable({ id: '0123456789ab', measure: 'count', rule: { measure: 'count', when } })).toBe(true)
    expect(listable({ id: '0123456789ab', measure: 'pct', rule: { measure: 'pct', when } })).toBe(true)
    expect(listable({ id: '0123456789ab', measure: 'median', rule: { measure: 'median', of: { field: 'rsi_14' } } })).toBe(false)
    expect(listable({ id: 'nothex', measure: 'count', rule: { when } })).toBe(false)
  })
})
