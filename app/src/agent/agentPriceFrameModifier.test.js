// Backlog #2 (stale #1038): "narrow the price column to 50" was claimed by the instant quote reader, which read "narrow" as a
// ticker and asked "I'm not sure which instrument 'narrow' means". ROOT CAUSE: a sentence that leaned on an everyday word (here
// "column", NOT_A_TICKER) is a price question only if it SAYS so (QUOTE_FRAME) — and "price" said so although it only MODIFIES
// the dropped word ("the price column"). Now a frame word counts only where the next word is not one the reader set aside.
// No new word list: the existing everyday-word set and frame are read in a new position.
import { describe, it, expect } from 'vitest'
import { parsePriceSentence } from './capabilities/marketDataPhrases'

const cands = (t) => (parsePriceSentence(t)?.candidates || []).map(c => c.text)
describe('a frame word modifying a set-aside word is no price question', () => {
  it.each([
    'narrow the price column to 50', 'widen the price column to 120', 'make the price column 80 wide', 'hide the price column',
  ])('"%s" → not claimed by the price reader', (t) => { expect(parsePriceSentence(t)).toBe(null) })
})
describe('controls: price questions are still read', () => {
  it.each([
    ['ZZZQ price', ['ZZZQ']], ['what is the price of ZZZQ', ['ZZZQ']], ['price of zzzq', ['zzzq']],
    ['nvda price', ['nvda']], ['price of nvda and set', ['nvda']], ['what is NVDA trading at', ['NVDA']], ['amd premarket', ['amd']],
  ])('"%s" → candidates %j', (t, want) => { expect(cands(t)).toEqual(want) })
})
