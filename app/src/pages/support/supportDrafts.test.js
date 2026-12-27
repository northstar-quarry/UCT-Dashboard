// The Support page's kept words (supportDrafts.js): what is kept, for whom, and when it goes.
// Every name and address is made up.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  DRAFT_MAX_AGE_MS, REPLY_DRAFTS_MAX, SIGNED_OUT_EVENT, SUPPORT_DRAFTS_STORE_NAME, clearReplySending, forgetSupportDrafts,
  formDraft, formSendId, keepFormDraft, keepFormSendId, keepReplyDraft, markReplySending, replyDraft, replySending,
} from './supportDrafts'
import { SIGNED_OUT_EVENT as PANEL_SIGNED_OUT_EVENT } from '../../components/help/reportDraft'
import { SUPPORT_MESSAGE_MAX, SUPPORT_SUBJECT_MAX } from '../../lib/supportLimits'

const stored = () => JSON.parse(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME) || 'null')
const FORM = { category: 'bug', subject: 'Chart froze', message: 'It froze at the open.' }

beforeEach(() => { window.localStorage.clear() })
afterEach(() => { vi.restoreAllMocks() })

describe('a new message', () => {
  it('is kept as typed and read back for the same member (a refresh, a closed tab: the disk is all there is)', () => {
    keepFormDraft('u1', FORM)
    expect(formDraft('u1')).toEqual(FORM)
  })

  it('stores words only: the topic, the subject, the message, and when', () => {
    keepFormDraft('u1', { ...FORM, files: [{ name: 'shot.png' }], context: { page: '/charts' }, urgent: true }, 1000)
    expect(stored()).toEqual({ v: 1, owner: 'u1', form: { ...FORM, at: 1000 }, replies: {} })
  })

  it('a topic alone is not a draft, and emptying the boxes takes the kept words away', () => {
    keepFormDraft('u1', { category: 'bug', subject: '  ', message: '' })
    expect(stored()).toBeNull()
    keepFormDraft('u1', FORM)
    keepFormDraft('u1', { category: 'bug', subject: '', message: '' })
    expect(formDraft('u1')).toBeNull()
    expect(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)).toBeNull()
  })

  it('never holds more than the boxes do', () => {
    keepFormDraft('u1', { category: 'x'.repeat(200), subject: 's'.repeat(SUPPORT_SUBJECT_MAX + 50), message: 'm'.repeat(SUPPORT_MESSAGE_MAX + 50) })
    const kept = formDraft('u1')
    expect([kept.category.length, kept.subject.length, kept.message.length]).toEqual([40, SUPPORT_SUBJECT_MAX, SUPPORT_MESSAGE_MAX])
  })

  it('words that did not change are not written again, so their age is not renewed', () => {
    keepFormDraft('u1', FORM, 1000)
    keepFormDraft('u1', FORM, 5000)
    expect(stored().form.at).toBe(1000)
    keepFormDraft('u1', { ...FORM, message: 'It froze twice.' }, 6000)
    expect(stored().form.at).toBe(6000)
  })
})

describe('a reply', () => {
  it('is kept per conversation', () => {
    keepReplyDraft('u1', 't1', 'Still frozen')
    keepReplyDraft('u1', 't2', 'Thanks, one more thing')
    expect(replyDraft('u1', 't1')).toBe('Still frozen')
    expect(replyDraft('u1', 't2')).toBe('Thanks, one more thing')
    expect(replyDraft('u1', 't3')).toBe('')
  })

  it('an emptied box takes that conversation’s words away and leaves the others', () => {
    keepReplyDraft('u1', 't1', 'Still frozen')
    keepReplyDraft('u1', 't2', 'Thanks')
    keepReplyDraft('u1', 't1', '   ')
    expect(replyDraft('u1', 't1')).toBe('')
    expect(replyDraft('u1', 't2')).toBe('Thanks')
    keepReplyDraft('u1', 't2', '')
    expect(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)).toBeNull()
  })

  it('keeps the newest ' + REPLY_DRAFTS_MAX + ': one more, and the one typed in longest ago goes', () => {
    for (let i = 0; i <= REPLY_DRAFTS_MAX; i += 1) keepReplyDraft('u1', `t${i}`, `reply ${i}`, 1000 + i)
    expect(Object.keys(stored().replies)).toHaveLength(REPLY_DRAFTS_MAX)
    expect(replyDraft('u1', 't0', 2000)).toBe('')
    expect(replyDraft('u1', `t${REPLY_DRAFTS_MAX}`, 2000)).toBe(`reply ${REPLY_DRAFTS_MAX}`)
  })

  it('sits beside a new message without disturbing it', () => {
    keepFormDraft('u1', FORM)
    keepReplyDraft('u1', 't1', 'Still frozen')
    expect(formDraft('u1')).toEqual(FORM)
    keepFormDraft('u1', { category: 'question', subject: '', message: '' })
    expect(replyDraft('u1', 't1')).toBe('Still frozen')
  })
})

describe('whose it is', () => {
  it('another member reads nothing, and their arrival deletes it', () => {
    keepFormDraft('u1', FORM)
    keepReplyDraft('u1', 't1', 'Still frozen')
    expect(formDraft('u2')).toBeNull()
    expect(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)).toBeNull()
    expect(formDraft('u1')).toBeNull()
    expect(replyDraft('u1', 't1')).toBe('')
  })

  it('another member writing over it leaves none of the first member’s words', () => {
    keepReplyDraft('u1', 't1', 'Mine')
    keepReplyDraft('u2', 't9', 'Theirs')
    expect(stored()).toMatchObject({ owner: 'u2', replies: { t9: { text: 'Theirs' } } })
    expect(Object.keys(stored().replies)).toEqual(['t9'])
  })

  it('a member id that is a number and one that is a string are the same member', () => {
    keepReplyDraft(42, 7, 'Still frozen')
    expect(replyDraft('42', '7')).toBe('Still frozen')
  })

  it('with nobody signed in nothing is read and nothing is written', () => {
    keepFormDraft(null, FORM)
    keepReplyDraft(undefined, 't1', 'Still frozen')
    keepReplyDraft('', 't1', 'Still frozen')
    expect(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)).toBeNull()
    keepFormDraft('u1', FORM)
    expect(formDraft(null)).toBeNull()
    expect(replyDraft(null, 't1')).toBe('')
    expect(formDraft('u1')).toEqual(FORM)          // and asking as nobody deleted nothing
  })
})

describe('when it goes', () => {
  it('a sign-out deletes it (the event AuthContext fires on the window)', () => {
    keepFormDraft('u1', FORM)
    keepReplyDraft('u1', 't1', 'Still frozen')
    window.dispatchEvent(new Event(SIGNED_OUT_EVENT))
    expect(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)).toBeNull()
  })

  it('the event is the one the report panel’s drafts hear', () => {
    expect(SIGNED_OUT_EVENT).toBe(PANEL_SIGNED_OUT_EVENT)
    expect(SIGNED_OUT_EVENT).toBe('uct:signed-out')
  })

  it('forgetSupportDrafts deletes it', () => {
    keepFormDraft('u1', FORM)
    forgetSupportDrafts()
    expect(formDraft('u1')).toBeNull()
  })

  it('words not typed in for ' + DRAFT_MAX_AGE_MS / 86400000 + ' days are dropped, on the disk too', () => {
    keepFormDraft('u1', FORM, 1000)
    keepReplyDraft('u1', 't1', 'Old', 1000)
    keepReplyDraft('u1', 't2', 'New', 1000 + DRAFT_MAX_AGE_MS - 5)
    const later = 1000 + DRAFT_MAX_AGE_MS
    expect(formDraft('u1', later - 1)).toEqual(FORM)       // CONTROL: one moment earlier it is still there
    expect(formDraft('u1', later)).toBeNull()
    expect(replyDraft('u1', 't1', later)).toBe('')
    expect(replyDraft('u1', 't2', later)).toBe('New')
    expect(stored()).toEqual({ v: 1, owner: 'u1', form: null, replies: { t2: { text: 'New', at: 1000 + DRAFT_MAX_AGE_MS - 5 } } })
  })
})

describe('a store that cannot be trusted', () => {
  it.each([
    ['not JSON', '{nope'],
    ['another shape', JSON.stringify(['u1'])],
    ['another version', JSON.stringify({ v: 2, owner: 'u1', form: { ...FORM, at: Date.now() }, replies: {} })],
    ['no owner', JSON.stringify({ v: 1, form: { ...FORM, at: Date.now() }, replies: {} })],
  ])('%s reads as nothing and is cleared away', (_what, raw) => {
    window.localStorage.setItem(SUPPORT_DRAFTS_STORE_NAME, raw)
    expect(formDraft('u1')).toBeNull()
    expect(replyDraft('u1', 't1')).toBe('')
    expect(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)).toBeNull()
  })

  it('entries that are not words are left out', () => {
    const at = Date.now()
    window.localStorage.setItem(SUPPORT_DRAFTS_STORE_NAME, JSON.stringify({
      v: 1, owner: 'u1', form: { category: 5, subject: ['x'], message: 'Kept', at },
      replies: { t1: { text: 7, at }, t2: 'loose', t3: { text: 'Kept too', at }, t4: { text: 'No time' } },
    }))
    expect(formDraft('u1')).toEqual({ category: '', subject: '', message: 'Kept' })
    expect(replyDraft('u1', 't3')).toBe('Kept too')
    expect(['t1', 't2', 't4'].map((id) => replyDraft('u1', id))).toEqual(['', '', ''])
  })

  it('storage that refuses (full, or blocked) never throws: the words are still in the box', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    expect(() => keepFormDraft('u1', FORM)).not.toThrow()
    expect(() => keepReplyDraft('u1', 't1', 'Still frozen')).not.toThrow()
    expect(stored()).toBeNull()                            // non-vacuity: the refusal was the store's own
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked') })
    expect(formDraft('u1')).toBeNull()
    expect(replyDraft('u1', 't1')).toBe('')
    expect(() => forgetSupportDrafts()).not.toThrow()
  })
})

// A send that the page did not see the end of (a refresh, a closed tab, a lost answer). Every id here is made up.
describe('a reply that is on its way', () => {
  it('is marked beside the kept words, which stay as they are: the words that went, when, and the message they came after', () => {
    keepReplyDraft('u1', 't1', 'Still frozen', 1000)
    markReplySending('u1', 't1', 'Still frozen', 'm7', 2000)
    expect(replyDraft('u1', 't1', 2500)).toBe('Still frozen')
    expect(replySending('u1', 't1', 2500)).toEqual({ words: 'Still frozen', at: 2000, after: 'm7' })
    expect(stored().replies.t1).toEqual({ text: 'Still frozen', at: 1000, sending: { words: 'Still frozen', at: 2000, after: 'm7' } })
  })

  it('typing on keeps the mark; emptying the box takes the words and the mark away', () => {
    keepReplyDraft('u1', 't1', 'Still frozen', 1000)
    markReplySending('u1', 't1', 'Still frozen', null, 2000)
    keepReplyDraft('u1', 't1', 'Still frozen And a second.', 3000)
    expect(replySending('u1', 't1', 3500)).toEqual({ words: 'Still frozen', at: 2000, after: null })
    keepReplyDraft('u1', 't1', '', 4000)
    expect(replySending('u1', 't1', 4500)).toBeNull()
    expect(stored()).toBeNull()
  })

  it('clearing the mark leaves the words', () => {
    keepReplyDraft('u1', 't1', 'Still frozen', 1000)
    markReplySending('u1', 't1', 'Still frozen', 'm7', 2000)
    clearReplySending('u1', 't1', 2500)
    expect(replySending('u1', 't1', 2600)).toBeNull()
    expect(stored().replies.t1).toEqual({ text: 'Still frozen', at: 1000 })
    clearReplySending('u1', 't1', 2700)                       // and again is nothing
    clearReplySending('u1', 'none', 2700)
  })

  it('a reply with no words (a picture alone) is not marked; nobody signed in marks nothing', () => {
    markReplySending('u1', 't1', '   ', 'm7', 2000)
    markReplySending(null, 't1', 'Still frozen', 'm7', 2000)
    expect(stored()).toBeNull()
    expect(replySending(null, 't1')).toBeNull()
  })

  it('where the words were not kept yet (the press came first), the mark keeps them', () => {
    markReplySending('u1', 't1', 'Still frozen', 'm7', 2000)
    expect(replyDraft('u1', 't1', 2500)).toBe('Still frozen')
  })

  it('another member reads no mark; a mark that is not one is left out', () => {
    keepReplyDraft('u1', 't1', 'Still frozen', 1000)
    markReplySending('u1', 't1', 'Still frozen', 'm7', 2000)
    expect(replySending('u2', 't1', 2500)).toBeNull()
    window.localStorage.setItem(SUPPORT_DRAFTS_STORE_NAME, JSON.stringify({
      v: 1, owner: 'u1', form: null, replies: { t1: { text: 'Still frozen', at: Date.now(), sending: { words: 7, at: 'now' } } },
    }))
    expect(replySending('u1', 't1')).toBeNull()
    expect(replyDraft('u1', 't1')).toBe('Still frozen')
  })
})

describe('the id a new message went out under', () => {
  const SENT = { subject: 'Chart froze', message: 'It froze at the open.', sendId: 'made-up-send-id-0001' }

  it('is kept with the words, read back with the words it stood for, and survives more typing', () => {
    keepFormDraft('u1', FORM, 1000)
    keepFormSendId('u1', SENT, 1500)
    expect(formSendId('u1', 1600)).toEqual(SENT)
    keepFormDraft('u1', { ...FORM, message: 'It froze at the open, twice.' }, 2000)
    expect(formSendId('u1', 2100)).toEqual(SENT)              // the page compares the words: other words get a new id
    expect(formDraft('u1', 2100)).toEqual({ ...FORM, message: 'It froze at the open, twice.' })   // and the draft reads as before
  })

  it('goes with the words: sent (the boxes emptied), signed out, or another member', () => {
    keepFormDraft('u1', FORM, 1000)
    keepFormSendId('u1', SENT, 1500)
    keepFormDraft('u1', { category: 'bug', subject: '', message: '' }, 2000)
    expect(formSendId('u1', 2100)).toBeNull()
    keepFormDraft('u1', FORM, 3000)
    keepFormSendId('u1', SENT, 3500)
    expect(formSendId('u2', 3600)).toBeNull()
    expect(formSendId('u1', 3700)).toBeNull()                 // the other member's arrival deleted it
  })

  it('with no words kept there is nothing to keep it with; an id that is not one is not kept', () => {
    keepFormSendId('u1', SENT, 1000)
    expect(stored()).toBeNull()
    keepFormDraft('u1', FORM, 2000)
    keepFormSendId('u1', { ...SENT, sendId: 'short' }, 2500)
    keepFormSendId('u1', { ...SENT, sendId: 'has spaces and <b>marks</b>' }, 2500)
    keepFormSendId(null, SENT, 2500)
    expect(formSendId('u1', 2600)).toBeNull()
    expect(stored().form).toEqual({ ...FORM, at: 2000 })
  })

  it('one read from a store that was tampered with is left out', () => {
    window.localStorage.setItem(SUPPORT_DRAFTS_STORE_NAME, JSON.stringify({
      v: 1, owner: 'u1', form: { ...FORM, at: Date.now(), sent: { subject: 'x', message: 'y', sendId: '../../etc' } }, replies: {},
    }))
    expect(formSendId('u1')).toBeNull()
    expect(formDraft('u1')).toEqual(FORM)
  })
})
