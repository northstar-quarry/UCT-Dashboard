// ⭐⭐ (2026-12-16) WHAT THE MEMBER ASKED FOR IS IN VIEW. Capability and dev sets on 820478: in 9 of 60 replies a part the member
// named was described only under "More about this", and twice a sentence was shown without the one it leans on. The replies
// below are those builds' own (capability K009, K010), not written for the test.
import { describe, it, expect } from 'vitest'
import { foldReply, askedWords } from './foldReply.js'

const K009_ASK = 'Smart money concepts indicator: swing highs and lows labelled HH, HL, LH, LL with BOS lines drawn from the broken swing'
const K009 = 'Each confirmed swing high gets a label above it, HH in teal when it is above the previous swing high and LH in red when it is below. '
  + 'Each swing low gets a label below it, HL in teal when it is above the previous swing low and LL in red when it is below; the first swing high and first swing low have nothing to compare with, so they are not labelled. '
  + "When a close breaks the last swing high (or low) for the first time, a dashed line runs from that broken swing's bar to the breaking bar at the swing's price, with a small BOS tag on it, teal for an upside break and red for a downside break. "
  + 'A small triangle marks each breaking bar, below it for an upside break and above it for a downside break. '
  + 'Swings are confirmed 5 bars after they form and are labelled on their own bar. '
  + 'You can change these in the settings: the swing length of 5 bars on each side, the 50 newest labels and 50 newest lines kept, and the colours. '
  + 'Want change-of-character (CHoCH) breaks drawn in their own colour? '
  + 'On the last 1499 daily bars, `Bullish BOS` fired 41 times, most recently 11 Nov; `Bearish BOS` fired 30 times, most recently 2 Nov.'

const K010_ASK = 'Draw the last 5 swing highs and swing lows as horizontal lines that end when price closes through them'
const K010 = 'Each of the newest 5 swing highs is drawn as a horizontal line in the swing-high colour (teal by default), and each of the newest 5 swing lows in the swing-low colour (red by default). '
  + 'Every line starts at its swing bar and runs right until the first close through it: above a swing high, or below a swing low. '
  + 'It stops on that bar and stays on the chart as a broken level. '
  + 'A line still running into the newest bar is a level price has not yet closed through. '
  + 'A swing needs 5 bars on each side, so it appears 5 bars after it forms. '
  + 'The count of 5, the 5-bar swing size and both colours can be changed in the settings. '
  + "Want a label with each level's price at the end of its line?"

describe('the things an ask names', () => {
  it('its words without the plural, its short capitals, and no filler', () => {
    const w = askedWords(K009_ASK)
    for (const x of ['hh', 'hl', 'lh', 'll', 'bos', 'line', 'swing', 'broken']) expect(w.has(x), x).toBe(true)
    for (const x of ['with', 'the', 'and', 'indicator', 'from']) expect(w.has(x), x).toBe(false)
    expect(askedWords('').size).toBe(0)
  })
})

describe('what the member asked for is in view', () => {
  it('THE FINDING: the BOS lines the member named were only under the fold', () => {
    const before = foldReply(K009)
    expect(before.text).not.toMatch(/BOS tag/)                                  // the fold as it was: the named part is hidden
    expect(before.more).toMatch(/BOS tag/)
    const f = foldReply(K009, 0, K009_ASK)
    expect(f.text).toMatch(/a dashed line runs from that broken swing's bar/)
    expect(f.text).toMatch(/HL in teal/)                                        // and the labels they named stay
    expect(f.more).toMatch(/You can change these in the settings/)              // a detail nobody asked about gives way
  })

  it('nothing is cut, and the order is the reply\'s own', () => {
    const f = foldReply(K009, 0, K009_ASK)
    const norm = (s) => s.replace(/\s+/g, ' ').trim()
    expect(norm(f.text).length + norm(f.more).length).toBe(norm(K009).length - 1)   // the one space between the two sides
    const at = (s) => K009.indexOf(s.slice(0, 40))
    const shown = f.text.match(/[^.?]+[.?]/g).map((s) => at(s.trim())).filter((i) => i >= 0)
    expect(shown).toEqual([...shown].sort((a, b) => a - b))
  })

  it('UCT\'s own lines and the question stay in view', () => {
    const f = foldReply(K009, 0, K009_ASK)
    expect(f.text).toMatch(/Want change-of-character/)
    expect(f.text).toMatch(/On the last 1499 daily bars/)
  })

  it('CONTROL: with no ask the fold is what it was', () => {
    expect(foldReply(K009, 0, '')).toEqual(foldReply(K009))
    expect(foldReply('Short reply.', 0, K009_ASK)).toEqual({ text: 'Short reply.', more: '' })
  })
})

describe('a sentence that leans on the one before it', () => {
  it('THE FINDING: "It stops on that bar." was shown without the sentence that says which bar', () => {
    // (as the fold was, this reply showed "It stops on that bar." and folded the sentence before it)
    for (const f of [foldReply(K010), foldReply(K010, 0, K010_ASK)]) {
      const shownAlone = /It stops on that bar/.test(f.text) && !/runs right until the first close through it/.test(f.text)
      expect(shownAlone).toBe(false)
    }
    // "end when price closes through them": asked, in view
    expect(foldReply(K010, 0, K010_ASK).text).toMatch(/runs right until the first close through it/)
  })

  it('also with no ask: the two are shown together or folded together', () => {
    const long = 'A teal line marks the level. ' + 'It is drawn from the pivot bar to the newest bar and it is recomputed on every bar of the chart. '.repeat(4)
      + 'The level is the highest close of the window. Those settings are in the panel. ' + 'More detail about nothing in particular follows here. '.repeat(3)
    const f = foldReply(long)
    if (/Those settings/.test(f.text)) expect(f.text).toMatch(/highest close of the window\. Those settings/)
    else expect(f.more).toMatch(/Those settings/)
  })
})
