// The words go with the member when they change what kind of report this is, and a reply being written to a
// conversation is kept while the panel is closed (reportDraft.js, 2026-12-26). In memory only, like every draft.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { carryDraft, getDraft, replyDraft, resetDrafts, setDraft, setReplyDraft, startSend, startText } from './reportDraft'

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
