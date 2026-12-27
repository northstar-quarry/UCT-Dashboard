// The developers' hand-off, in words (Release 5): the mark on an inbox row, the "With developers" tab, and every
// sentence of the hand-off panel. Pure, so each is said here once, letter for letter.
import { describe, it, expect } from 'vitest'
import * as copy from './handoffCopy'
import {
  HANDOFF_STEPS, LAST_STEP_OWN, NOTE_COUNT_FROM, NOTE_MAX, SAID, STATE_LINE, WITH_DEVELOPERS_LABEL, againLine, agoWords,
  byHandLine, fixDetail, handoffMark, isWithDevelopers, noteCount, prefillFor, stepState, stepsOf, toldLine, wordsLine,
} from './handoffCopy'

const NOW = Date.parse('2026-12-24T12:00:00Z')
// An em dash or an en dash: a pause is a comma, a colon or a full stop on these screens.
const DASH = new RegExp('[' + String.fromCharCode(0x2014, 0x2013) + ']')

describe('the mark on an inbox row', () => {
  it('every state a report is with the developers in has its mark', () => {
    expect(handoffMark('queued', false)).toEqual({ text: 'With the developers', tone: 'quiet' })
    expect(handoffMark('picked', false)).toEqual({ text: 'Developers are on it', tone: 'quiet' })
    expect(handoffMark('merged', false)).toEqual({ text: 'Fix ready, not live yet', tone: 'quiet' })
    expect(handoffMark('live', false)).toEqual({ text: 'Fixed, tell them', tone: 'gold' })
  })

  // 2026-12-26: the owner is not a developer. No mark says "Dev:", "queued" or "merged".
  it('no mark uses a developer word', () => {
    for (const state of ['queued', 'picked', 'merged', 'live']) {
      for (const own of [false, true]) {
        expect(handoffMark(state, own).text).not.toMatch(/\bdev\b|queued|merged|commit|pull request/i)
      }
    }
  })

  it('a fix that is live on his own report reads "Fixed, close it": there is nobody to tell', () => {
    expect(handoffMark('live', true)).toEqual({ text: 'Fixed, close it', tone: 'gold' })
    // Only a real true is his own: a row from a server that sends nothing reads as a member's.
    expect(handoffMark('live', undefined).text).toBe('Fixed, tell them')
    expect(handoffMark('live', 'yes').text).toBe('Fixed, tell them')
  })

  it('while the developers have it the mark is the same on his own report', () => {
    expect(handoffMark('queued', true)).toEqual(handoffMark('queued', false))
    expect(handoffMark('picked', true)).toEqual(handoffMark('picked', false))
    expect(handoffMark('merged', true)).toEqual(handoffMark('merged', false))
  })

  it('told, off and none have none, and neither does a state nobody knows', () => {
    expect(handoffMark('told', false)).toBeNull()
    expect(handoffMark('off', false)).toBeNull()
    expect(handoffMark('none', false)).toBeNull()
    expect(handoffMark(null, false)).toBeNull()
    expect(handoffMark(undefined, false)).toBeNull()
    expect(handoffMark('', false)).toBeNull()
    expect(handoffMark('shipped', false)).toBeNull()
    // a word every object answers to is not a state
    expect(handoffMark('constructor', false)).toBeNull()
    expect(handoffMark('toString', true)).toBeNull()
  })

  it('gold is the live mark and no other', () => {
    const tones = ['queued', 'picked', 'merged', 'live'].map(st => handoffMark(st, false).tone)
    expect(tones).toEqual(['quiet', 'quiet', 'quiet', 'gold'])
  })
})

describe('the "With developers" tab', () => {
  it('is named in sentence case', () => {
    expect(WITH_DEVELOPERS_LABEL).toBe('With developers')
  })

  it('holds queued, picked up, merged and live', () => {
    expect(['queued', 'picked', 'merged', 'live'].map(isWithDevelopers)).toEqual([true, true, true, true])
  })

  it('never a report that was told, taken back or never sent', () => {
    expect(['told', 'off', 'none', null, undefined, '', 'constructor'].map(isWithDevelopers))
      .toEqual([false, false, false, false, false, false, false])
  })

  it('a row is in the tab exactly when it carries a mark', () => {
    for (const st of ['queued', 'picked', 'merged', 'live', 'told', 'off', 'none', null]) {
      expect(isWithDevelopers(st), String(st)).toBe(handoffMark(st, false) !== null)
    }
  })
})

describe('the steps', () => {
  it('are the five, in order', () => {
    expect(HANDOFF_STEPS).toEqual([
      { key: 'queued', label: 'Sent to developers' },
      { key: 'picked', label: 'Picked up' },
      { key: 'merged', label: 'Fix ready' },
      { key: 'live', label: 'Fix live' },
      { key: 'told', label: 'Reporter told' },
    ])
    expect(LAST_STEP_OWN).toBe('Closed')
  })

  it('the server\'s "Fix merged" is the one label not printed as sent: the owner reads "Fix ready"', () => {
    const steps = stepsOf({ steps: [
      { key: 'picked', label: 'Picked up', at: '2026-12-24T09:05:00Z' },
      { key: 'merged', label: 'Fix merged', at: '2026-12-24T10:00:00Z' },
      { key: 'live', label: 'Fix live', at: null },
    ] })
    expect(steps).toEqual([
      { key: 'picked', label: 'Picked up', at: '2026-12-24T09:05:00Z' },
      { key: 'merged', label: 'Fix ready', at: '2026-12-24T10:00:00Z' },
      { key: 'live', label: 'Fix live', at: null },
    ])
    for (const view of [null, { self: true }, { steps: [{ key: 'merged', label: 'Fix merged' }] }]) {
      expect(stepsOf(view).map(st => st.label).join(' ')).not.toMatch(/merged|queued/i)
    }
  })

  it('a view is printed as the server sent it: its labels, its stamps', () => {
    const steps = stepsOf({ self: false, steps: [
      { key: 'queued', label: 'Sent to developers', at: '2026-12-24T09:00:00Z' },
      { key: 'told', label: 'Somebody told', at: null },
    ] })
    expect(steps).toEqual([
      { key: 'queued', label: 'Sent to developers', at: '2026-12-24T09:00:00Z' },
      { key: 'told', label: 'Somebody told', at: null },
    ])
  })

  it('a step with no key or no label is left out', () => {
    const steps = stepsOf({ steps: [null, { key: 'queued' }, { label: 'Picked up' }, 'merged', { key: 'live', label: 'Fix live', at: '' }] })
    expect(steps).toEqual([{ key: 'live', label: 'Fix live', at: null }])
  })

  it('a view with no steps gets the five with no stamps; on his own report the last reads "Closed"', () => {
    expect(stepsOf({ self: false }).map(st => st.label)).toEqual(['Sent to developers', 'Picked up', 'Fix ready', 'Fix live', 'Reporter told'])
    expect(stepsOf({ self: true, steps: [] }).map(st => st.label)).toEqual(['Sent to developers', 'Picked up', 'Fix ready', 'Fix live', 'Closed'])
    expect(stepsOf(null).map(st => st.at)).toEqual([null, null, null, null, null])
    expect(stepsOf(undefined).map(st => st.key)).toEqual(['queued', 'picked', 'merged', 'live', 'told'])
  })

  it('a step is done only when the server stamped it: an earlier one with no stamp was skipped', () => {
    const at = '2026-12-24T09:00:00Z'
    // standing on the third step (index 2)
    expect(stepState(2, 2, at)).toBe('now')
    expect(stepState(2, 2, null)).toBe('now')
    expect(stepState(0, 2, at)).toBe('done')
    expect(stepState(1, 2, null)).toBe('skipped')
    expect(stepState(1, 2, '')).toBe('skipped')
    expect(stepState(1, 2, undefined)).toBe('skipped')
    expect(stepState(3, 2, null)).toBe('ahead')
    // a later step is ahead even if a stamp from an earlier round is still on it
    expect(stepState(4, 2, at)).toBe('ahead')
    // a state that is not one of the steps: nothing is done, nothing is skipped
    expect([0, 1, 2, 3, 4].map(i => stepState(i, -1, i === 0 ? at : null))).toEqual(['ahead', 'ahead', 'ahead', 'ahead', 'ahead'])
    expect(copy.SKIPPED).toBe('skipped')
  })
})

describe('whose words go, said before the tap', () => {
  it('the two sentences, letter for letter', () => {
    expect(copy.WORDS_INCLUDED).toBe('Their words are included: this member has agreed to AI features.')
    expect(copy.WORDS_WITHHELD).toBe('Their words are not included. Write what the developers need to know, in your own words.')
  })

  it('the stand-in for withheld never gives a reason: only the server knows why', () => {
    expect(copy.WORDS_WITHHELD).not.toMatch(/agreed|AI features/i)
    expect(wordsLine({ member_words: 'withheld' })).not.toMatch(/agreed|AI features/i)
  })

  it('the server\'s own sentence is the one printed', () => {
    expect(wordsLine({ member_words: 'withheld', words_line: 'Your words are included: this is your own report.' }))
      .toBe('Your words are included: this is your own report.')
    expect(wordsLine({ member_words: 'included', words_line: '  From the server.  ' })).toBe('From the server.')
  })

  it('a view that names only the case gets the sentence for it', () => {
    expect(wordsLine({ member_words: 'included' })).toBe(copy.WORDS_INCLUDED)
    expect(wordsLine({ member_words: 'withheld' })).toBe(copy.WORDS_WITHHELD)
    expect(wordsLine({ member_words: 'withheld', words_line: '   ' })).toBe(copy.WORDS_WITHHELD)
    expect(wordsLine({ member_words: 'included', words_line: 7 })).toBe(copy.WORDS_INCLUDED)
  })

  it('a view that says neither says nothing (it is never guessed)', () => {
    expect(wordsLine({})).toBe('')
    expect(wordsLine({ member_words: 'maybe' })).toBe('')
    expect(wordsLine(null)).toBe('')
  })
})

describe('the panel\'s sentences', () => {
  it('before the tap', () => {
    expect(copy.SEND).toBe('Send to developers')
    expect(copy.SEND_AGAIN).toBe('Send to developers again')
    expect(copy.CANCEL).toBe('Cancel')
    expect(copy.NOTE_LABEL_OPTIONAL).toBe('Note for the developers (optional)')
    expect(copy.NOTE_LABEL).toBe('Note for the developers')
    expect(copy.NOTE_PLACEHOLDER).toBe('What to look at first')
    expect(copy.NOTE_HINT).toBe('Do not put the member’s name here.')
    expect(copy.NOTE_HINT_WITHHELD).toBe('Use your own words. Do not paste what they wrote.')
    expect(copy.NOTE_NEEDED).toBe('Write what the developers need to know first.')
    expect(NOTE_MAX).toBe(300)
  })

  it('what the tap sends: the words when they go, the note when they do not', () => {
    expect(copy.WHAT_IS_SENT).toBe('Sends the report’s number, their words and page details to the developers’ queue, where a coding session reads them. Their account name and email are masked where we find them. The picture never goes.')
    expect(copy.WHAT_IS_SENT_WITHHELD).toBe('Sends the report’s number, your note and page details to the developers’ queue, where a coding session reads them. Their words and the picture never go.')
  })

  it('neither sentence promises that a name or an address never goes: masking is best effort', () => {
    for (const text of [copy.WHAT_IS_SENT, copy.WHAT_IS_SENT_WITHHELD]) {
      expect(text, text).not.toMatch(/never the name|the address/i)
    }
    expect(copy.WHAT_IS_SENT).toMatch(/masked where we find them/)
    // with the words withheld nothing of theirs goes, so nothing is said about masking
    expect(copy.WHAT_IS_SENT_WITHHELD).not.toMatch(/masked/)
  })

  it('the count under the note starts near the limit', () => {
    expect(NOTE_COUNT_FROM).toBe(250)
    expect(noteCount(287)).toBe('287 of 300')
  })

  it('after the tap', () => {
    expect(STATE_LINE).toEqual({
      queued: 'Waiting for the developers to pick it up.',
      picked: 'The developers are working on it.',
      merged: 'The fix is ready. It is not live yet.',
    })
    expect(copy.TAKE_BACK).toBe('Take back')
    expect(copy.FIXED_AND_LIVE).toBe('Fixed and live')
    expect(copy.TELL).toBe('Tell the reporter')
    expect(copy.EDIT_FIRST).toBe('Edit first')
    expect(copy.TELL_HINT).toBe('Sends this as your reply, emails the member and closes the report as Fixed.')
    expect(copy.CLOSE_SELF).toBe('Close as fixed')
    expect(copy.ALREADY_TOLD).toBe('Already told them')
    expect(copy.ALREADY_TOLD_HINT).toBe('Marks this as told. Sends nothing.')
    expect(copy.EDIT_FIRST_NOTE_OPEN).toBe('Send or clear your internal note first.')
    expect(copy.OPEN_AGAIN).toBe('It is open again.')
  })

  it('a told report that is open again: the server says whether the member wrote back', () => {
    expect(againLine({ again_line: 'They wrote back after the fix.' })).toBe('They wrote back after the fix.')
    expect(againLine({ again_line: ' It is open again. ' })).toBe('It is open again.')
    // the server said nothing on purpose (marked told by hand, never closed): nothing is said
    expect(againLine({ again_line: '' })).toBe('')
    // a view with no line of its own: the sentence that claims nothing. "They wrote back" is never guessed here.
    expect(againLine({})).toBe('It is open again.')
    expect(againLine({ again_line: 7, self: false })).toBe('It is open again.')
    expect(againLine(null)).toBe('It is open again.')
    expect(Object.values(copy).filter(v => typeof v === 'string' && /wrote back/i.test(v))).toEqual([])
  })

  it('what each tap says when it worked, and the one line for a tap that did not', () => {
    expect(SAID).toEqual({
      sent: 'Sent to developers.', takenBack: 'Taken back.', told: 'Told. Closed as Fixed.',
      markedTold: 'Marked as told. Nothing was sent.', closed: 'Closed as fixed.',
    })
    expect(copy.FAILED).toBe('That didn’t go through. Try again.')
  })

  it('the holding reply that fills an empty reply box, and its own for an idea', () => {
    expect(copy.PREFILL).toBe("We can see the problem and have passed it to our developers. We'll tell you here when it is fixed.")
    expect(copy.PREFILL_IDEA).toBe("We have passed your idea to our developers. We'll tell you here when there is news.")
    expect(prefillFor('idea')).toBe(copy.PREFILL_IDEA)
    expect(prefillFor('problem')).toBe(copy.PREFILL)
    expect(prefillFor(undefined)).toBe(copy.PREFILL)
    // an idea is not a problem, and nothing is promised about it
    expect(copy.PREFILL_IDEA).not.toMatch(/problem|fixed/i)
  })

  it('no sentence has a dash for a pause, an emoji, or a word the support screens do not use', () => {
    const strings = []
    const walk = (v) => {
      if (typeof v === 'string') strings.push(v)
      else if (v instanceof Map || v instanceof Set) [...v.values()].forEach(walk)
      else if (v && typeof v === 'object') Object.values(v).forEach(walk)
    }
    Object.values(copy).forEach(walk)
    ;['queued', 'picked', 'merged', 'live'].forEach(st => [true, false].forEach(own => strings.push(handoffMark(st, own).text)))
    strings.push(fixDetail(6301, '4f2a91c8d0'), byHandLine('by_hand', 'a data repair'), byHandLine('by_hand', ''), toldLine(false, '2026-12-24T10:00:00Z', NOW), toldLine(true, null, NOW),
      toldLine(false, '2026-12-24T10:00:00Z', NOW, 'by_hand'))
    expect(strings.length).toBeGreaterThan(40)
    for (const text of strings) {
      expect(text, text).not.toMatch(DASH)
      expect(text, text).not.toMatch(/\bticket|\bresolved\b|\bin progress\b/i)
      expect(text, text).not.toMatch(/\p{Extended_Pictographic}/u)
    }
  })
})

describe('the fix, in one line', () => {
  it('"Pull request 6301, commit 4f2a91c8d0"', () => {
    expect(fixDetail(6301, '4f2a91c8d0')).toBe('Pull request 6301, commit 4f2a91c8d0')
  })

  it('says whatever part is known, and nothing when neither is', () => {
    expect(fixDetail(6301, null)).toBe('Pull request 6301')
    expect(fixDetail(null, '4f2a91c8d0')).toBe('Commit 4f2a91c8d0')
    expect(fixDetail(null, null)).toBe('')
    expect(fixDetail(0, '   ')).toBe('')
    expect(fixDetail(-3, undefined)).toBe('')
    expect(fixDetail('6301', ' 4f2a91c8d0 ')).toBe('Pull request 6301, commit 4f2a91c8d0')
    expect(fixDetail(63.5, 12345)).toBe('')
  })

  // 2026-12-26: in the inbox drawer the numbers sit folded under the panel, behind "Fix details".
  it('the fold in the drawer is called "Fix details", and its line says who the numbers are for', () => {
    expect(copy.FIX_DETAILS).toBe('Fix details')
    expect(copy.fixDetailLine(6301, '4f2a91c8d0')).toBe('For the developers: pull request 6301, commit 4f2a91c8d0')
    expect(copy.fixDetailLine(6301, null)).toBe('For the developers: pull request 6301')
    expect(copy.fixDetailLine(null, '4f2a91c8d0')).toBe('For the developers: commit 4f2a91c8d0')
  })

  it('with neither number there is no line, so no fold is drawn', () => {
    expect(copy.fixDetailLine(null, null)).toBe('')
    expect(copy.fixDetailLine(0, '  ')).toBe('')
  })

  it('a fix marked live by hand says so, with the reason', () => {
    expect(byHandLine('by_hand', 'A data repair on the worker')).toBe('Marked live by hand: A data repair on the worker')
    expect(byHandLine('by_hand', '   ')).toBe('Marked live by hand.')
    expect(byHandLine('by_hand', null)).toBe('Marked live by hand.')
  })

  it('a fix the tool proved says nothing about how', () => {
    expect(byHandLine('served', 'ignored')).toBe('')
    expect(byHandLine(null, '')).toBe('')
  })
})

describe('how long ago, in whole words', () => {
  it('minutes, hours and days, each singular at one', () => {
    expect(agoWords('2026-12-24T11:59:40Z', NOW)).toBe('just now')
    expect(agoWords('2026-12-24T11:59:00Z', NOW)).toBe('1 minute ago')
    expect(agoWords('2026-12-24T11:15:00Z', NOW)).toBe('45 minutes ago')
    expect(agoWords('2026-12-24T11:00:00Z', NOW)).toBe('1 hour ago')
    expect(agoWords('2026-12-24T10:00:00Z', NOW)).toBe('2 hours ago')
    expect(agoWords('2026-12-23T12:00:00Z', NOW)).toBe('1 day ago')
    expect(agoWords('2026-12-21T09:00:00Z', NOW)).toBe('3 days ago')
  })

  it('a stamp with no zone is the server\'s UTC, and one ahead of this clock is "just now"', () => {
    expect(agoWords('2026-12-24 10:00:00', NOW)).toBe('2 hours ago')
    expect(agoWords('2026-12-24T12:00:30Z', NOW)).toBe('just now')
  })

  it('no stamp, or one that does not parse, is no time at all', () => {
    expect(agoWords(null, NOW)).toBe('')
    expect(agoWords('', NOW)).toBe('')
    expect(agoWords('not a date', NOW)).toBe('')
  })

  it('"Reporter told 2 hours ago." and, on his own report, "Closed as fixed 2 hours ago."', () => {
    expect(toldLine(false, '2026-12-24T10:00:00Z', NOW)).toBe('Reporter told 2 hours ago.')
    expect(toldLine(true, '2026-12-24T10:00:00Z', NOW)).toBe('Closed as fixed 2 hours ago.')
  })

  it('with no stamp it still says what happened', () => {
    expect(toldLine(false, null, NOW)).toBe('Reporter told.')
    expect(toldLine(true, undefined, NOW)).toBe('Closed as fixed.')
  })

  it('marked told by hand it says so: nothing was sent from here', () => {
    expect(toldLine(false, '2026-12-24T10:00:00Z', NOW, 'by_hand')).toBe('Marked as told 2 hours ago.')
    expect(toldLine(false, null, NOW, 'by_hand')).toBe('Marked as told.')
    expect(toldLine(false, '2026-12-24T10:00:00Z', NOW, 'reply')).toBe('Reporter told 2 hours ago.')
    // his own report is closed, never "told", however it was marked
    expect(toldLine(true, '2026-12-24T10:00:00Z', NOW, 'by_hand')).toBe('Closed as fixed 2 hours ago.')
  })
})
