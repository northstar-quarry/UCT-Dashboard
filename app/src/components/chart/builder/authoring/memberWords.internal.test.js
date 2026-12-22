// AN INTERNAL ERROR NEVER TELLS THE MEMBER TO REPHRASE (ruling 2026-11-18).
//
// Found live: a remembered choice broke a turn inside the door, and the window said "The UCT Agent
// couldn't produce a valid change for that. Try rephrasing it." No wording of the request would
// have gone differently. The failure is ours, so the sentence says so and says what to do.

import { describe, it, expect } from 'vitest'
import { memberRefusal, INTERNAL, TOOK_TOO_LONG } from './memberWords'

describe('internal:error in member words', () => {
  const said = memberRefusal('internal:error', 'anything the server said')

  it('says it was on our side, that nothing changed, and to try again', () => {
    expect(said).toBe("That didn't work on our side and nothing was changed. Try again in a moment.")
    expect(said).toBe(INTERNAL)
  })

  it('never asks the member to rephrase, and never blames the request', () => {
    expect(said).not.toMatch(/rephras|valid change|for that/i)
  })

  it('is said whatever reason the server sent, including none', () => {
    expect(memberRefusal('internal:error')).toBe(INTERNAL)
    expect(memberRefusal('internal:anything-else', 'x')).toBe(INTERNAL)
  })

  it('a turn that passed its ceiling is said by name (ruling 2026-11-18), whatever the server sent', () => {
    // (2026-12-12, coordinator's ruling over audit D10) first person, with the way forward: the same ask again
    expect(memberRefusal('internal:timeout', 'anything')).toBe('I ran out of time building that, so nothing changed. Try it again: a second try can get through.')
    expect(TOOK_TOO_LONG).not.toMatch(/main part/)
    expect(memberRefusal('internal:timeout')).toBe(TOOK_TOO_LONG)
    expect(TOOK_TOO_LONG).not.toBe(INTERNAL)
    expect(TOOK_TOO_LONG).not.toMatch(/rephras/i)
  })

  it('a script that was written and refused says so, and an outage stays an outage (2026-12-12)', () => {
    const own = 'I wrote a script for this, but it did not pass my checks, so nothing changed. Ask again: a second try can get it right.'
    for (const gate of ['model:js-shape', 'script:shape', 'script:rounds', 'converse:js-rounds', 'envelope:named-read-substituted']) expect(memberRefusal(gate, own), gate).toBe(own)
    for (const gate of ['model:transport', 'model:unavailable']) expect(memberRefusal(gate, own)).toMatch(/briefly unavailable/)
    expect(memberRefusal('model:js-shape', 'compute(): ReferenceError x')).not.toMatch(/ReferenceError/)
  })
  // (2026-12-21, member-experience audit item 8) the door's sentence for a build OUR CHECKS refused is still what the
  // member is told (audit D10), but no longer as a confession: the plain outcome first, then what the check found
  // (`failureWords.plainCheckFailure`; every door sentence is run in `failureWords.test.js`)
  it('a refused build says the plain outcome, then what the check found, from the server’s own sentence', () => {
    const own = "I looked back one bar more than the number of bars you asked for, so I changed nothing. Ask again and I'll build it as you described; if it fails again, ask for one part at a time."
    expect(memberRefusal('envelope:within-off-by-one', own)).toBe('That build did not pass UCT’s checks, so nothing on your chart changed. What the check found: it looked back one bar more than the number of bars you asked for.')
    expect(memberRefusal('envelope:reference', 'My change named a part of the indicator that does not exist, so I changed nothing.'))
      .toBe('That build did not pass UCT’s checks, so nothing on your chart changed. What the check found: its change named a part of the indicator that does not exist.')
    // CONTROL: a third-person or plumbing reason on the same gates is never shown
    expect(memberRefusal('envelope:within-off-by-one', 'the assistant looked back one bar more')).toMatch(/Try rephrasing it/)
    expect(memberRefusal('model:no-tool', 'I x')).toMatch(/Try rephrasing it/)
  })

  it('CONTROL: a fault in the answer itself still gets the rephrase sentence, and an outage its own', () => {
    expect(memberRefusal('envelope:schema', 'x')).toMatch(/Try rephrasing it/)
    expect(memberRefusal('model:no-tool', 'x')).toMatch(/Try rephrasing it/)
    expect(memberRefusal('model:transport', 'x')).toMatch(/briefly unavailable/)
    expect(memberRefusal('model:transport', 'x')).not.toBe(INTERNAL)
  })
})
