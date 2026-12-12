// ⛔ (2026-12-12, the audit's browser check: "09: 30") what a member must read exactly as it was written. Found in 359 of 6,975
// saved replies: a space after every comma and colon, "10–20%" as "10: 20%", "NYSE:AD" as "ad".
import { describe, expect, it } from 'vitest'
import { plainText } from './plainWords'
import RECORDED from './plainWords.recorded.json'

const KEPT = ['09:30', '09:30-16:00', '09:30–16:00', '1,000', '1,000,000', '12,26,9', '20,1.5', '2:1', '10–20%', '$10–$20', '8–21', '3–1.5',
  'NYSE:AD', 'NASDAQ:AAPL', 'CBOE:VIX', 'https://uct.example/a?b=1,2:3', 'pivothigh(high,5,5)', 'sma(close,20)', '2026-12-12', '1:30:00']

describe('plainText never touches', () => {
  it.each(KEPT)('%s', (t) => {
    expect(plainText(`It reads ${t} here.`)).toBe(`It reads ${t} here.`)
    expect(plainText(`It reads this (${t}), then stops: ${t}`)).toBe(`It reads this (${t}), then stops: ${t}`)
  })
  it.each(Object.entries(RECORDED))('saved replies, %s: each one reads as it was written', (_kind, rows) => {
    expect(rows.length).toBeGreaterThan(0)
    for (const [sentence, token] of rows) expect(plainText(sentence), sentence).toContain(token)
  })
  it('CONTROL: what it is for still happens', () => {
    expect(plainText('nothing was changed -- Schaff Trend Cycle')).toBe('Nothing was changed: Schaff Trend Cycle')
    expect(plainText('a pause — then a run')).toBe('A pause: then a run')
    expect(plainText('your entries (MY:OWN_ENTRIES and MY:OWN_EXITS) are read')).toBe('Your entries are read')
    expect(plainText('it reads MY:OWN_STOP_LEVELS , and COT:ES_NET .')).toBe('It reads your stop levels, and es net.')
  })
})
