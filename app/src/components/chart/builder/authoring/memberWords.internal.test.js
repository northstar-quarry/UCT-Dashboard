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
    // (2026-12-09, communication audit D10) first person, with the way forward: a smaller ask, never a bare retry
    expect(memberRefusal('internal:timeout', 'anything')).toBe("I ran out of time on the full build, so nothing changed. Ask me for just the main part first and I'll build that, then add the rest.")
    expect(TOOK_TOO_LONG).not.toMatch(/Try again\.$/)
    expect(memberRefusal('internal:timeout')).toBe(TOOK_TOO_LONG)
    expect(TOOK_TOO_LONG).not.toBe(INTERNAL)
    expect(TOOK_TOO_LONG).not.toMatch(/rephras/i)
  })

  it('a refused build whose server sentence is already first person is said as it is (audit D10)', () => {
    const own = "I looked back one bar more than the number of bars you asked for, so I changed nothing. Ask again and I'll build it as you described; if it fails again, ask for one part at a time."
    expect(memberRefusal('envelope:within-off-by-one', own)).toBe(own)
    expect(memberRefusal('envelope:reference', 'My change named a part of the indicator that does not exist, so I changed nothing.')).toMatch(/^My change/)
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
