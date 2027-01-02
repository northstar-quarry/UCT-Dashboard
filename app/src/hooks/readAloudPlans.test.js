// What the voice assistant can read out of the page, and what it no longer claims to.
import { describe, expect, it } from 'vitest'
import { buildReadAloudPlan } from './readAloudPlans'

describe('the read-aloud plans', () => {
  // (2027-01-02) Both asked routes the server does not have (/api/journal/daily/<day>, /api/journal/weekly/<day>), so
  // they never spoke a word, and they stood in the Notebook's first load.
  it.each(['daily note', "today's note", 'my note', 'weekly review', 'weekly recap', 'week recap'])('there is no plan for "%s"', (key) => {
    expect(buildReadAloudPlan(key, { sessionId: 7 })).toBe(null)
  })

  it.each([
    ['morning wire', 'voice-morning-wire'], ['uct20 picks', 'voice-uct20-picks'],
    ['morning briefing', 'voice-morning-brief'], ['brief me', 'voice-morning-brief'],
    ['closing briefing', 'voice-closing-brief'], ['eod recap', 'voice-closing-brief'],
  ])('"%s" still has its plan', (key, trackId) => {
    expect(buildReadAloudPlan(key, { sessionId: 7 })?.trackId).toBe(trackId)
  })
})
