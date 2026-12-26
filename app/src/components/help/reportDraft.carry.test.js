// The words go with the member when they change what kind of report this is, and a reply being written to a
// conversation is kept while the panel is closed (reportDraft.js, 2026-12-26). In memory only, like every draft.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  carryDraft, dropUntyped, getDraft, replyDraft, resetDrafts, setDraft, setReplyDraft, startSend, startText,
} from './reportDraft'

beforeEach(() => { resetDrafts() })
afterEach(() => { resetDrafts() })

describe('carryDraft: changing the kind', () => {
  it('moves the words in the box to the kind chosen, and leaves none behind', () => {
    setDraft('problem', 'The chart froze')
    expect(carryDraft('problem', 'question', 'The chart froze')).toBe(true)
    expect(getDraft('question').text).toBe('The chart froze')
    expect(getDraft('problem').text).toBe('')
  })

  it('moves words nobody has typed over yet (a prefill is in no draft)', () => {
    expect(getDraft('problem')).toBeNull()
    expect(carryDraft('problem', 'idea', 'About Discord report 1042: ')).toBe(true)
    expect(getDraft('idea').text).toBe('About Discord report 1042: ')
  })

  it('without the box’s words, moves what the draft holds', () => {
    setDraft('problem', 'Kept words')
    expect(carryDraft('problem', 'idea')).toBe(true)
    expect(getDraft('idea').text).toBe('Kept words')
  })

  it('what the panel was opened with goes along, so the door that opened it does not lead the words twice', () => {
    setDraft('problem', 'About 1042: it froze', 'About 1042: ')
    carryDraft('problem', 'question', 'About 1042: it froze')
    expect(startText('question', 'About 1042: ')).toBe('About 1042: it froze')
  })

  it('moves nothing when there are no words', () => {
    expect(carryDraft('problem', 'idea', '   ')).toBe(false)
    expect(carryDraft('problem', 'idea', '')).toBe(false)
    expect(getDraft('idea')).toBeNull()
  })

  it('moves nothing onto a kind that holds words of its own: each keeps its own', () => {
    setDraft('problem', 'A problem')
    setDraft('idea', 'An idea')
    expect(carryDraft('problem', 'idea', 'A problem')).toBe(false)
    expect(getDraft('problem').text).toBe('A problem')
    expect(getDraft('idea').text).toBe('An idea')
  })

  it('moves nothing onto a kind whose send has not answered yet', () => {
    startSend('idea', () => new Promise(() => {}))
    setDraft('problem', 'A problem')
    expect(carryDraft('problem', 'idea', 'A problem')).toBe(false)
    expect(getDraft('problem').text).toBe('A problem')
  })

  it('the same kind is no move', () => {
    setDraft('problem', 'A problem')
    expect(carryDraft('problem', 'problem', 'A problem')).toBe(false)
    expect(getDraft('problem').text).toBe('A problem')
  })
})

describe('what a panel was opened with, and nobody typed over', () => {
  it('stays under its kind when the kind chosen holds words of its own: coming back shows it again', () => {
    setDraft('idea', 'An old idea')
    expect(carryDraft('problem', 'idea', 'About 1042: ')).toBe(false)
    expect(startText('problem', '')).toBe('About 1042: ')
    // and the old idea does not move into the problem on the way back
    expect(carryDraft('idea', 'problem', 'An old idea')).toBe(false)
    expect(getDraft('idea').text).toBe('An old idea')
    expect(startText('problem', '')).toBe('About 1042: ')
  })

  it('goes along to an empty kind, and back again with the member', () => {
    expect(carryDraft('problem', 'idea', 'About 1042: ')).toBe(true)
    expect(startText('idea', '')).toBe('About 1042: ')
    expect(carryDraft('idea', 'problem', 'About 1042: ')).toBe(true)
    expect(startText('problem', '')).toBe('About 1042: ')
    expect(startText('idea', '')).toBe('')
  })

  it('is forgotten when the panel closes: it never turns up later as a draft the member did not write', () => {
    carryDraft('problem', 'idea', 'About 1042: ')
    dropUntyped()
    expect(getDraft('idea')).toBeNull()
    expect(startText('idea', '')).toBe('')
  })

  it('typed over, it is the member’s own, and is kept', () => {
    carryDraft('problem', 'idea', 'About 1042: ')
    setDraft('idea', 'About 1042: a weekly line')
    dropUntyped()
    expect(getDraft('idea').text).toBe('About 1042: a weekly line')
  })

  it('the member’s own words are never touched by a panel closing', () => {
    setDraft('problem', 'The chart froze')
    carryDraft('problem', 'question', 'The chart froze')
    dropUntyped()
    expect(getDraft('question').text).toBe('The chart froze')
  })

  it('a kind whose send has not answered keeps everything', () => {
    carryDraft('problem', 'idea', 'About 1042: ')
    startSend('idea', () => new Promise(() => {}))
    dropUntyped()
    expect(getDraft('idea').text).toBe('About 1042: ')
  })
})

describe('a send that failed, then a change of kind', () => {
  it('why it failed goes with the words: the kind they left opens clean, not empty under an alert', async () => {
    setDraft('problem', 'The chart froze')
    await startSend('problem', () => ({ line: 'It did not send.' }))
    expect(getDraft('problem').line).toBe('It did not send.')
    carryDraft('problem', 'question', 'The chart froze')
    expect(getDraft('problem')).toEqual({ text: '', line: '' })
    expect(getDraft('question').text).toBe('The chart froze')
  })
})

describe('a reply being written', () => {
  it('is kept per conversation, whether its id is a number or a string', () => {
    expect(replyDraft(12)).toBe('')
    setReplyDraft(12, 'Still happens on the 5 minute chart')
    expect(replyDraft('12')).toBe('Still happens on the 5 minute chart')
    expect(replyDraft(13)).toBe('')
  })

  it('goes when the box is emptied', () => {
    setReplyDraft('a', 'words')
    setReplyDraft('a', '')
    expect(replyDraft('a')).toBe('')
    setReplyDraft('a', 'words')
    setReplyDraft('a', null)
    expect(replyDraft('a')).toBe('')
  })

  it('belongs to one member: it is dropped with every other draft', () => {
    setReplyDraft('a', 'words')
    resetDrafts()
    expect(replyDraft('a')).toBe('')
  })
})
