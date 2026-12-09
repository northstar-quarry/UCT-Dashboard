// Chart IQ r17 STRUCTURES (v6.16): every new engine word that ships has a "What the marks mean" entry, and the key stays
// clean (no odds / win rates, never "EP", none of the panel's banned words).
import { describe, expect, it } from 'vitest'
import { KEY } from './ChartIqPanel'

const WORDS = ['Bear flag', 'Failed breakout', '3 weeks tight', 'inferred', 'Rising wedge', 'H&S top', 'Inverse H&S', 'Pennant']   // + r18 (v6.17)

describe('r17 structures legend', () => {
  it('names every new word', () => {
    const text = KEY.join(' ')
    for (const w of WORDS) expect(text).toContain(w)
  })
  it('stays clean', () => {
    const text = KEY.join(' ')
    expect(text).not.toMatch(/\bEPs?\b|episodic|odds|win ?rate|probabilit|Plan|Stop|Target|Record|ATR|random/i)
  })
})
