// ⭐⭐ (2026-12-21, member-experience audit item 8) WHAT A MEMBER READS WHEN A TURN FAILS, STATE BY STATE.
// One table: each failure state → the sentence in the transcript (`memberWords.memberRefusal`) → the dock's reply and
// its buttons (`studio/plainWords.friendlyRefusal`). Positives: a lost connection is named; no plan, no access and an
// ended session offer no "Try again"; nor does a build the door says asking again will not help; the helper has one
// name. Controls: an outage, a timeout, a limit and a refusal in the door's own words read as they did.
import { describe, it, expect } from 'vitest'
import { FAILURE_WORDS, HELPER, accessState, retryCannotHelp } from './failureWords'
import { memberRefusal, INTERNAL, TOOK_TOO_LONG } from './memberWords'
import { friendlyRefusal } from '../studio/plainWords'

const WORDS = 'show me when the close crosses above the 50 day average'
const AGAIN = { label: 'Try again', message: WORDS }
const LIBRARY = { label: 'Browse UCT’s built-in indicators', action: 'library' }
const DESCRIBE = { label: 'Describe it a different way', action: 'describe', words: WORDS }
/** What the member reads: the transcript line, then the dock's reply over it (as the studio composes them). */
function read(gate, reason = '') {
  const line = memberRefusal(gate, reason)
  const dock = friendlyRefusal({ gate, reason, lines: [line], words: WORDS, kind: 'refusal' })
  return { line, text: dock.text, steps: dock.steps, tone: dock.tone }
}

const CONFESSION = 'I tested the distance on both sides of the line, and you asked for one side only, so I changed nothing. Ask again: a second try can get it right.'
const UNSERVED = 'I read UCT data that is not being served right now, so I changed nothing. Asking again will not help until it is served.'
const BREADTH = "I read a breadth series UCT is not serving right now, so I changed nothing. Asking again will not help until it is served; a count of UCT's own universe can be built instead."

// state | gate | the door's reason | transcript line | dock text | dock buttons
const TABLE = [
  ['offline: the connection dropped', 'network', 'Could not reach the server — check your connection and try again.',
    FAILURE_WORDS.offline, FAILURE_WORDS.offline, [AGAIN]],
  ['no plan', 'http:402', 'Custom indicators require a paid plan.', FAILURE_WORDS.noPlan, FAILURE_WORDS.noPlan, [LIBRARY]],
  ['no access', 'http:403', 'Admin access required', FAILURE_WORDS.noAccess, FAILURE_WORDS.noAccess, [LIBRARY]],
  ['signed out', 'http:401', 'Not authenticated', FAILURE_WORDS.signedOut, FAILURE_WORDS.signedOut,
    [{ label: 'Put my words back in the box', action: 'describe', words: WORDS }]],
  ['data that is not being served: the door’s sentence whole, and no Try again', 'envelope:data-read-unserved', UNSERVED, UNSERVED, UNSERVED, [DESCRIBE]],
  ['breadth that is not being served, with what can be built instead', 'envelope:data-read-breadth', BREADTH, BREADTH, BREADTH, [DESCRIBE]],
  // ── controls: these read as they did ──
  ['CONTROL an outage on our side', 'http:502', 'The UCT Agent could not answer (502).',
    'The UCT Agent is briefly unavailable. Try again in a moment.', FAILURE_WORDS.unavailable, [AGAIN, LIBRARY]],
  ['CONTROL the model could not be reached', 'model:transport', 'the UCT Agent could not be reached',
    'The UCT Agent is briefly unavailable. Try again in a moment.', FAILURE_WORDS.unavailable, [AGAIN, LIBRARY]],
  ['CONTROL an internal error', 'internal:error', INTERNAL, INTERNAL, FAILURE_WORDS.unavailable, [AGAIN, LIBRARY]],
  ['CONTROL a turn that ran out of time', 'internal:timeout', TOOK_TOO_LONG, TOOK_TOO_LONG,
    'I ran out of time building that, so nothing changed.', [AGAIN]],
  ['CONTROL today’s allowance is used up', 'cost:user', '',
    "You've used today's UCT Agent allowance. It renews each day — your indicators are unaffected, and you can still edit them in the Formula tab.",
    FAILURE_WORDS.allowance, [LIBRARY, { label: 'Write the formula yourself', action: 'formula' }]],
  ['CONTROL a build our checks refused, in the door’s own words, can be asked again', 'envelope:one-sided-distance', CONFESSION, CONFESSION,
    'I tested the distance on both sides of the line, and you asked for one side only, so I changed nothing.', [AGAIN, DESCRIBE]],
  ['CONTROL a script our checks refused, in the door’s own words', 'model:js-shape', 'I wrote a script for this, but it did not pass my checks, so nothing was added.',
    'I wrote a script for this, but it did not pass my checks, so nothing was added.',
    'I wrote a script for this, but it did not pass my checks, so nothing was added.', [AGAIN, DESCRIBE]],
]

describe('each failure state, to what the member reads', () => {
  it.each(TABLE)('%s', (_state, gate, reason, line, text, steps) => {
    const r = read(gate, reason)
    expect(r.line).toBe(line)
    expect(r.text).toBe(text)
    expect(r.steps).toEqual(steps)
  })

  it('no plan, no access and an ended session never offer "Try again"; a lost connection does', () => {
    for (const gate of ['http:401', 'http:402', 'http:403']) {
      expect(accessState(gate).retry).toBe(false)
      expect(read(gate).steps.map((s) => s.label)).not.toContain('Try again')
      expect(read(gate).steps.length).toBeGreaterThan(0)       // there is always a next step
      expect(read(gate).tone).toBe('cant')
    }
    expect(accessState('network')).toEqual({ state: 'offline', retry: true })
    expect(read('network').tone).toBe('retry')
    // CONTROL: a build failure, an outage and a limit are not these states
    for (const gate of ['http:500', 'http:429', 'http:428', 'model:transport', 'envelope:schema', 'internal:timeout', '', null]) expect(accessState(gate)).toBeNull()
  })

  it('a lost connection is named as the member’s connection, never as the helper being unavailable', () => {
    const r = read('network', 'Could not reach the server — check your connection and try again.')
    expect(r.text).toMatch(/offline or the connection dropped/)
    expect(r.text).toMatch(/Check your connection/)
    expect(`${r.line} ${r.text}`).not.toMatch(/unavailable/)
    // CONTROL: an outage on our side still says so
    expect(read('http:503').text).toBe(FAILURE_WORDS.unavailable)
  })
})

describe('where the door says asking again will not help', () => {
  it('only that sentence turns the Try again off', () => {
    expect(retryCannotHelp(UNSERVED)).toBe(true)
    expect(retryCannotHelp(BREADTH)).toBe(true)
    for (const s of [CONFESSION, 'Ask again: a second try can get it right.', 'I ran out of time building that, so nothing changed.', '', null, undefined]) expect(retryCannotHelp(s)).toBe(false)
  })
  it('the dock keeps the sentence that says so (it was cut off the reply)', () => {
    expect(read('envelope:data-read-unserved', UNSERVED).text).toMatch(/Asking again will not help until it is served\.$/)
    expect(read('envelope:data-read-breadth', BREADTH).text).toMatch(/can be built instead\.$/)
    // CONTROL: the "Ask again" tail of an ordinary refusal is still dropped from the reply (the button says it)
    expect(read('envelope:one-sided-distance', CONFESSION).text).not.toMatch(/Ask again/)
  })
})

describe('one name for the helper', () => {
  it('every failure sentence names it "the UCT Agent" or nothing', () => {
    expect(HELPER).toBe('the UCT Agent')
    const said = [...Object.values(FAILURE_WORDS), ...TABLE.flatMap((row) => [row[3], row[4]]),
      memberRefusal('http:429', '', { retryAfterS: 600 }), memberRefusal('http:429'), memberRefusal('cost:global'), memberRefusal('rate:busy')]
    for (const s of said) {
      expect(s).not.toMatch(/\bthe assistant\b|\bThe assistant\b|UCT Intelligence|\bUCT AI\b|\bthe bot\b/)
    }
    expect(memberRefusal('http:429', '', { retryAfterS: 600 })).toBe("You've reached this hour's limit of requests to the UCT Agent. Try again in about 10 minutes.")
  })
})
