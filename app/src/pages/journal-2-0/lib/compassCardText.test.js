import { describe, it, expect } from 'vitest'
import { cardText } from './compassCardText'

describe('a Compass card drawn without the emoji older cards carried', () => {
  it('drops a leading emoji from Compass\'s own posted cards only', () => {
    expect(cardText({ content: '🔭 **CRWD — WATCH**', metadata: { source: 'proactive_daemon' } })).toBe('**CRWD — WATCH**')
    expect(cardText({ content: '⚑ **NVDA broke 215**', metadata: { source: 'proactive_daemon' } })).toBe('**NVDA broke 215**')
    expect(cardText({ content: '🔭 my own words', metadata: null })).toBe('🔭 my own words')
    expect(cardText({ content: '**Plain**', metadata: { source: 'proactive_daemon' } })).toBe('**Plain**')
  })
})

describe('older Compass cards read in the words new cards use', () => {
  it('turns the engine codes of a pre-2026-12-20 watch card into words', () => {
    const m = { content: '🔭 **CRWD — WATCH — wedge** — CRWD\n\ncandle score 65; regime: bull_correction', metadata: { source: 'proactive_daemon', symbol: 'CRWD' } }
    expect(cardText(m)).toBe('**CRWD: wedge, watch**\n\ncandle score 65; regime: bull_correction'.replace('candle score 65; regime: bull_correction', 'Candle score 65. Market: bull correction.'))
  })
  it('leaves a card it does not recognise alone', () => {
    const m = { content: '**NVDA broke 215**\n\nYour stop is 210.', metadata: { source: 'proactive_daemon', symbol: 'NVDA' } }
    expect(cardText(m)).toBe('**NVDA broke 215**\n\nYour stop is 210.')
  })
})
