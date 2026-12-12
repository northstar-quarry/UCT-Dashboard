// (2026-12-12, canary) the dock showed the first 400 characters of a formula's reply: 122 of 148 ended inside a sentence.
import { describe, expect, it } from 'vitest'
import { SAID_MAX, saidOf } from './authoringSession'
import schema from './patchSchema.json'

// BASE rep1 breadth-004, turn 0, as the door sent it
const REPLY = 'This draws NYSE new 52-week highs minus new 52-week lows as bars in their own pane, green at or above zero and red below, with an orange 10-day simple average over them. Bars above zero mean more stocks are making new highs than new lows, and the average smooths that over the last 10 sessions. The average length (10) can be changed in the settings; the count covers NYSE-listed operating companies, so it can differ from other vendors\' figures. Want an alert when the 10-day average crosses above zero?'

describe('what the member reads of a reply', () => {
  it('THE FINDING: a recorded reply is shown whole', () => {
    expect(REPLY.length).toBeGreaterThan(400)
    expect(saidOf(REPLY)).toBe(REPLY)
  })
  it('nothing the contract lets the door send is cut', () => {
    expect(SAID_MAX).toBe(schema.properties.reply.maxLength)
    expect(saidOf('a'.repeat(SAID_MAX))).toHaveLength(SAID_MAX)
  })
  it('CONTROL: past the contract it ends at a sentence, and is still bounded', () => {
    const t = saidOf('One short sentence here. '.repeat(400))
    expect(t.length).toBeLessThanOrEqual(SAID_MAX)
    expect(t.endsWith('here.')).toBe(true)
    expect(saidOf('x'.repeat(9000))).toHaveLength(SAID_MAX)
    expect(saidOf(null)).toBe('')
  })
})
