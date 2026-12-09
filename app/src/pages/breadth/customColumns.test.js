/** (owner 2026-12-06) custom metrics as Monitor columns: shading by rarity in their own history, formats. Synthetic. */
import { describe, it, expect } from 'vitest'
import { shadeOf, fmtFor, shownOf, displayFor, customCh, listable } from './customColumns'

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

// (owner 2026-12-09) name answers and ✓ / ✗ / label columns
describe('name and words columns', () => {
  it('shows a name answer as it is, never as a number', () => {
    const f = displayFor('top')
    expect(f('Semiconductors')).toBe('Semiconductors')
    expect(f(null)).toBe('')
    expect(f(12)).toBe('')
  })
  it('turns a number into a check mark against its threshold', () => {
    const f = displayFor('pct', { check: ['>', 50] })
    expect(f(70)).toBe('✓')
    expect(f(44.4)).toBe('✗')
    expect(f(null)).toBe('')
  })
  it('reads the first band a value is under, else the top words (same rule as the server)', () => {
    const show = { bands: [[40, 'Risk-off'], [60, 'Neutral']], else: 'Risk-on' }
    expect([10, 40, 59.9, 60, 90].map(v => shownOf(show, v))).toEqual(['Risk-off', 'Neutral', 'Neutral', 'Risk-on', 'Risk-on'])
  })
  it('keeps the number format without show', () => {
    expect(displayFor('pct')(44.44)).toBe('44.4')
  })
  it('sizes the column for its answer', () => {
    expect(customCh('top', { n: 1 })).toBe(14)
    expect(customCh('top', { n: 3 })).toBe(24)
    expect(customCh('pct', { show: { check: ['>', 50] } })).toBe(3)
    expect(customCh('pct', { show: { bands: [[40, 'Risk-off']], else: 'Constructive' } })).toBe(12)
  })
  it('a name answer has no stock list behind its cell', () => {
    expect(listable({ id: 'abcdef123456', measure: 'top', rule: { when: {} } })).toBe(false)
  })
})
