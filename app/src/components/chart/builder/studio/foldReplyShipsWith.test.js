import { describe, expect, it } from 'vitest'
import { foldReply, shipsWith } from './foldReply'

// ⭐⭐ (2026-12-23) "The visible reply never says which events were preloaded": the sentence that says what a build ships with,
// or where the member's own values go, stood under "More about this". The replies below are written for this test.
const squeeze = (s) => s.replace(/\s+/g, '')
const lead = 'Each holiday week is shaded pale green behind the candles, and an orange dot sits above the first session of each week. '
  + 'A table in the top right lists each week with its dates, the stock move, the index move over the same days and the gap between them. '
  + 'A move runs from the close before the first day to the last close of the week, or the newest close while the week is still open. '
  + 'Gains read green and losses read red in the table. '
  + 'A thin grey line marks the close before each week starts, so the move can be read off the chart. '
const filler = 'Read a wide gap as a week the stock went its own way, and a narrow one as a week it simply followed the index along. '.repeat(3)
const tail = 'Want an alert on the first session of each holiday week?'
const shownIn = (reply, s) => {
  const { text, more } = foldReply(reply)
  expect(squeeze(text + more)).toHaveLength(squeeze(reply).length)                    // nothing is lost
  return squeeze(text).includes(squeeze(s)) && !squeeze(more).includes(squeeze(s))
}

describe('what the build ships with is not one press away', () => {
  it.each([
    'The Thanksgiving, Christmas and New Year weeks of 2023 to 2025 come preloaded as events 1 to 9.',
    'The 2024 and 2025 holiday weeks are preloaded, Monday to Friday.',
    'Rows 1 to 4 are prefilled with the last four holiday weeks.',
    'The last three holiday weeks fill slots 1 to 3.',
    'Slots 7 to 10 stay off until you name them.',
    'Slots 7 to 10 are left for your own events, each with a name, dates and a note.',
    'The first slot holds the 2025 Christmas week until you type your own dates and a note for it.',
  ])('⭐ shown: "%s"', (s) => {
    const reply = lead + filler + s + ' ' + filler + tail
    expect(shipsWith(s)).toBe(true)
    expect(shownIn(reply, s)).toBe(true)
    expect(foldReply(reply).more).not.toBe('')                                       // the rest still folds
  })

  it('CONTROL: the same place, without those words, stays folded as before', () => {
    const s = 'The Thanksgiving, Christmas and New Year weeks of 2023 to 2025 are events 1 to 9 at the start.'
    expect(shipsWith(s)).toBe(false)
    expect(shownIn(lead + filler + s + ' ' + filler + tail, s)).toBe(false)
  })

  it.each([
    'Pair the shading with your own read of the trend before you act on it.',          // "with your own" is advice
    'The dot colour is a preset you can change in the settings.',                      // "preset" alone
    'The table loads the newest 500 bars of the index.',                                // "loads", not "preloaded"
  ])('CONTROL: not this kind: "%s"', (s) => {
    expect(shipsWith(s)).toBe(false)
  })

  it('CONTROL: a list, or a long sentence, is never forced into view', () => {
    expect(shipsWith('Preloaded weeks:\n- Thanksgiving 2024\n- Christmas 2024\n')).toBe(false)
    expect(shipsWith(`The holiday weeks of ${'2015, '.repeat(40)}and 2025 are preloaded.`)).toBe(false)
  })

  it('CONTROL: a short reply is shown whole, as before', () => {
    const reply = 'An orange dot marks each holiday week. The 2024 weeks are preloaded. Want an alert?'
    expect(foldReply(reply)).toEqual({ text: reply, more: '' })
  })
})
