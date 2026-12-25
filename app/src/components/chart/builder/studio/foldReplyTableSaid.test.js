import { describe, expect, it } from 'vitest'
import { foldReply } from './foldReply'

// ⭐ (2026-12-25) the door's line for a table the reply did not name (`api/services/door_table_said.py`) stays in view under a
// long reply, as its line for a results table does. The replies below are written for this test.
const squeeze = (s) => s.replace(/\s+/g, '')
const lead = 'A cyan line marks the entry a cent over yesterday\'s high and a red line marks the stop at its low. '
  + 'The share count risks one percent of the account between those two prices, rounded down to whole shares. '
const filler = 'A wider stop buys fewer shares for the same risk, and a tighter one buys more until the account caps it. '.repeat(3)
const tail = 'Want an alert when price trades through the entry?'
const shownIn = (reply, s) => {
  const { text, more } = foldReply(reply)
  expect(squeeze(text + more)).toHaveLength(squeeze(reply).length)                    // nothing is lost
  return squeeze(text).includes(squeeze(s)) && !squeeze(more).includes(squeeze(s))
}

describe('the door\'s table line', () => {
  it.each([
    'On the chart: a table lists Entry, Stop, Risk per share, Shares, and 3 more.',
    'On the chart: a table of 9 rows.',
  ])('⭐ stays in view: "%s"', (s) => {
    const reply = lead + filler + s + ' ' + filler + tail
    expect(foldReply(reply).more).not.toBe('')                                       // the rest still folds
    expect(shownIn(reply, s)).toBe(true)
  })

  it('CONTROL: a writer\'s sentence in the same place folds as before', () => {
    const s = 'On the chart the sizing reads off the newest bar alone, whatever bar the cursor is on.'
    expect(shownIn(lead + filler + s + ' ' + filler + tail, s)).toBe(false)
  })
})
