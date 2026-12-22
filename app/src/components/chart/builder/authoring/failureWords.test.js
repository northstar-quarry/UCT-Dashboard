// ⭐⭐ (2026-12-21, member-experience audit item 8) WHAT A MEMBER READS WHEN A TURN FAILS, STATE BY STATE.
// One table: each failure state → the sentence in the transcript (`memberWords.memberRefusal`) → the dock's reply and
// its buttons (`studio/plainWords.friendlyRefusal`). Positives: a lost connection is named; no plan, no access and an
// ended session offer no "Try again"; a build our checks refused is not voiced as a confession; the helper has one
// name. Controls: an outage, a timeout, a limit and a decline in the door's own words read as they did.
// The check-failure rule runs over the sentences the door sends (`doorRefusals.recorded.json`, a recorded copy;
// `tests/test_member_failure_words_fixture.py` holds the door to the SHAPE the rule recognises).
import { describe, it, expect } from 'vitest'
import { FAILURE_WORDS, HELPER, accessState, plainCheckFailure } from './failureWords'
import { memberRefusal, INTERNAL, TOOK_TOO_LONG } from './memberWords'
import { friendlyRefusal } from '../studio/plainWords'
import DOOR from './doorRefusals.recorded.json'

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
const CHECKED = 'That build did not pass UCT’s checks, so nothing on your chart changed. What the check found: it tested the distance on both sides of the line, and you asked for one side only.'

// state | gate | the door's reason | transcript line | dock text | dock buttons
const TABLE = [
  ['offline: the connection dropped', 'network', 'Could not reach the server — check your connection and try again.',
    FAILURE_WORDS.offline, FAILURE_WORDS.offline, [AGAIN]],
  ['no plan', 'http:402', 'Custom indicators require a paid plan.', FAILURE_WORDS.noPlan, FAILURE_WORDS.noPlan, [LIBRARY]],
  ['no access', 'http:403', 'Admin access required', FAILURE_WORDS.noAccess, FAILURE_WORDS.noAccess, [LIBRARY]],
  ['signed out', 'http:401', 'Not authenticated', FAILURE_WORDS.signedOut, FAILURE_WORDS.signedOut,
    [{ label: 'Put my words back in the box', action: 'describe', words: WORDS }]],
  ['a build our checks refused', 'envelope:one-sided-distance', CONFESSION, CHECKED, CHECKED, [AGAIN, DESCRIBE]],
  ['a build our checks refused, with the door’s guidance', 'envelope:days-choice-in-days', DOOR['envelope:days-choice-in-days'],
    'That build did not pass UCT’s checks, so nothing on your chart changed. What the check found: it kept offering a version on this chart’s bars under the name of the days you asked for. On a daily chart this builds as asked.'.replace(/’s bars/, "'s bars"),
    'That build did not pass UCT’s checks, so nothing on your chart changed. What the check found: it kept offering a version on this chart’s bars under the name of the days you asked for. On a daily chart this builds as asked.'.replace(/’s bars/, "'s bars"),
    [AGAIN, DESCRIBE]],
  ['data that is not being served: trying again cannot work', 'envelope:data-read-unserved', DOOR['envelope:data-read-unserved'],
    FAILURE_WORDS.dataNotServed, FAILURE_WORDS.dataNotServed, [DESCRIBE]],
  ['breadth that is not being served, with what can be built instead', 'envelope:data-read-breadth', DOOR['envelope:data-read-breadth'],
    `${FAILURE_WORDS.dataNotServed} A count of UCT's own universe can be built instead.`,
    `${FAILURE_WORDS.dataNotServed} A count of UCT's own universe can be built instead.`, [DESCRIBE]],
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

describe('a build our own checks refused is not voiced as a confession', () => {
  const confessions = Object.entries(DOOR).filter(([, s]) => /^(?:I|My)\b.*\bI changed nothing\b/.test(s.split(/(?<=[.!?])\s+/)[0]))

  it('the record holds the door’s sentences (not vacuous)', () => {
    expect(Object.keys(DOOR).length).toBeGreaterThanOrEqual(90)
    expect(confessions.length).toBeGreaterThanOrEqual(70)
  })

  it.each(confessions)('%s', (gate, said) => {
    const plain = plainCheckFailure(said)
    expect(plain).not.toBeNull()
    // no first person, no "I changed nothing", and the plain outcome comes first
    expect(plain.text).not.toMatch(/\b(?:I|me|my|My)\b/)
    expect(plain.text).not.toMatch(/changed nothing/)
    const stuck = /Asking again will not help/.test(said)
    expect(plain.retryHelps).toBe(!stuck)
    expect(plain.text.startsWith(stuck ? FAILURE_WORDS.dataNotServed : `${FAILURE_WORDS.checkFailed} What the check found: it`)).toBe(true)
    expect(plain.text).not.toMatch(/Ask again|a second try can get it right/)       // the button says that
    expect(plain.text).toMatch(/[.!?]$/)
    expect(plain.text).not.toMatch(/\.\.|\s{2,}|,\./)
    // said once, and saying it again changes nothing
    expect(plainCheckFailure(plain.text)).toBeNull()
    // the member reads it in both places, with a button that can work (the gates whose sentence is shown: a `named:` or
    // `converse:` gate has wording of its own)
    if (!gate.startsWith('envelope:')) return
    const r = read(gate, said)
    expect(r.line).toBe(plain.text)
    expect(r.text).toBe(plain.text)
    expect(r.steps.map((s) => s.label).includes('Try again')).toBe(!stuck)
    expect(r.steps.length).toBeGreaterThan(0)
  })

  it.each(Object.entries(DOOR).filter(([g, s]) => !confessions.some(([cg]) => cg === g) && s))(
    'CONTROL %s is not such a sentence and is left to the existing wording', (_gate, said) => {
      expect(plainCheckFailure(said)).toBeNull()
    })

  it('CONTROL: a first-person reply that is not a refused build is said as it is', () => {
    for (const s of ['I can’t draw ES futures. UCT has price bars for US stocks and ETFs.', 'I ran out of time building that, so nothing changed.',
      'I wrote a script for this, but it did not pass my checks, so nothing was added.', 'Built 2 lines.', '', null]) expect(plainCheckFailure(s)).toBeNull()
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
