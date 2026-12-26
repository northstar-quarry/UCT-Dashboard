// The rules the Support page and the report panel's conversations both read (lib/supportThread.js): one authority
// for each, so the page and the panel never say two things.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FIX_ASK, FIX_NO, FIX_YES, FIX_YES_HEARD, RATING_OPTIONS, STILL_WRONG_MESSAGE, asksIfFixed, closedLine, confirmFixed,
  extractDiagnostics, hasNewReply, isClosed, markSeen, reportNote, restAfterSend, splitUrgent, uploadAll,
} from './supportThread'

const fixed = (more = {}) => ({ id: 't1', status: 'resolved', status_word: 'Fixed', ...more })

beforeEach(() => { localStorage.clear() })
afterEach(() => { vi.restoreAllMocks() })

describe('what a conversation is', () => {
  it('closed is read from the status alone', () => {
    expect(isClosed({ status: 'resolved' })).toBe(true)
    expect(isClosed({ status: 'open' })).toBe(false)
    expect(isClosed(null)).toBe(false)
  })

  it('an urgent subject loses its tag and says so', () => {
    expect(splitUrgent('[URGENT] Chart is blank')).toEqual({ urgent: true, subject: 'Chart is blank' })
    expect(splitUrgent('[urgent]Chart is blank')).toEqual({ urgent: true, subject: 'Chart is blank' })
    expect(splitUrgent('Chart is blank')).toEqual({ urgent: false, subject: 'Chart is blank' })
    expect(splitUrgent(null)).toEqual({ urgent: false, subject: '' })
  })

  it('the diagnostics a report carries are split from the member’s words', () => {
    expect(extractDiagnostics('It froze.\n\n```diagnostics\npage: /charts\n```')).toEqual({ body: 'It froze.', diag: 'page: /charts' })
    expect(extractDiagnostics('Just words')).toEqual({ body: 'Just words', diag: null })
    expect(extractDiagnostics('')).toEqual({ body: '', diag: null })
  })
})

describe('"New reply"', () => {
  it('the server’s own answer wins', () => {
    expect(hasNewReply({ id: 't1', unread: 1, last_sender: 'member' })).toBe(true)
    expect(hasNewReply({ id: 't1', unread: 0, last_sender: 'admin', updated_at: '2026-12-25 10:00:00' })).toBe(false)
  })

  it('from an older server: our reply is new until this browser has opened it', () => {
    const t = { id: 't9', last_sender: 'admin', updated_at: '2026-12-25 10:00:00' }
    expect(hasNewReply(t)).toBe(true)
    markSeen('t9', t.updated_at)
    expect(hasNewReply(t)).toBe(false)
    expect(hasNewReply({ ...t, updated_at: '2026-12-25 11:00:00' })).toBe(true)
    expect(hasNewReply({ ...t, last_sender: 'member' })).toBe(false)
  })
})

describe('"Is it fixed for you?"', () => {
  it('the words', () => {
    expect([FIX_ASK, FIX_YES, FIX_NO, STILL_WRONG_MESSAGE]).toEqual(['Is it fixed for you?', 'Yes, it’s fixed', 'Still wrong', 'It is still wrong.'])
    expect(FIX_YES_HEARD).toBe('Thanks for confirming.')
  })

  it('is asked of a report closed as fixed, until the member has said yes', () => {
    expect(asksIfFixed(fixed({ fix_confirmed: false }))).toBe(true)
    expect(asksIfFixed(fixed({ fix_confirmed: true }))).toBe(false)
  })

  it('a server that says nothing about it (one from before the question existed) is not asked on behalf of', () => {
    // during a release the page can be newer than the server: "Yes" would have nowhere to go
    expect(asksIfFixed(fixed())).toBe(false)
    expect(asksIfFixed(fixed({ fix_confirmed: null }))).toBe(false)
  })

  it('is not asked of an open report, or of one closed any other way', () => {
    expect(asksIfFixed({ status: 'open', status_word: 'Fixed' })).toBe(false)
    expect(asksIfFixed({ status: 'resolved', status_word: 'Planned' })).toBe(false)
    expect(asksIfFixed({ status: 'resolved', status_word: 'Closed' })).toBe(false)
    expect(asksIfFixed(null)).toBe(false)
  })

  it('"Yes" is one POST for that report, and says whether the server kept it', async () => {
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200 }))
    expect(await confirmFixed('t1')).toBe(true)
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/auth/tickets/t1/fix-confirmed', { method: 'POST' })
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 400 }))
    expect(await confirmFixed('t1')).toBe(false)
    globalThis.fetch = vi.fn(async () => { throw new Error('offline') })
    expect(await confirmFixed('t1')).toBe(false)
  })
})

describe('what is left in a reply box once a reply has gone', () => {
  it('nothing, when the box still holds what was sent', () => {
    expect(restAfterSend('Still blank', 'Still blank')).toBe('')
    expect(restAfterSend('', '')).toBe('')
  })

  it('what the member typed on after it, while it was on its way', () => {
    expect(restAfterSend('Still blank\nAnd the volume pane too', 'Still blank')).toBe('And the volume pane too')
    expect(restAfterSend('Still blank and more', 'Still blank')).toBe('and more')
  })

  it('all of it, when they changed what was there', () => {
    expect(restAfterSend('Something else', 'Still blank')).toBe('Something else')
    expect(restAfterSend('Sti', 'Still blank')).toBe('Sti')
  })

  it('a reply that was pictures alone leaves the words written since', () => {
    expect(restAfterSend('Here is another', '')).toBe('Here is another')
    expect(restAfterSend(undefined, undefined)).toBe('')
  })
})

describe('the lines a member reads', () => {
  it('the quiet line under a report in the list', () => {
    expect(reportNote(fixed())).toBe('Tell us if it is still wrong.')
    expect(reportNote(fixed({ fix_confirmed: true }))).toBe('')
    expect(reportNote({ status_word: 'Planned', status_note: '  In the January release  ' })).toBe('In the January release')
    expect(reportNote({ status_word: 'Not planned', status_note: '' })).toBe('')
    expect(reportNote({ status_word: 'We replied' })).toBe('')
    expect(reportNote(null)).toBe('')
  })

  it('the line over a closed conversation', () => {
    expect(closedLine({ resolved_by: 'member', status_word: 'Fixed' })).toBe('You marked this solved. Still stuck? Reopen it, or just reply.')
    expect(closedLine(fixed())).toBe('Fixed. Still wrong? Reply here.')
    expect(closedLine(fixed({ fix_confirmed: true }))).toBe('Fixed, and you confirmed it. Wrong again? Reply here.')
    expect(closedLine({ status_word: 'Planned' })).toBe('Planned. More to add? Reply here.')
    expect(closedLine({ status_word: 'Not planned' })).toBe('Not planned. More to add? Reply here.')
    expect(closedLine({ status_word: 'Closed' })).toBe('We closed this. Still stuck? Reopen it, or just reply.')
  })

  it('the three ratings, best first', () => {
    expect(RATING_OPTIONS).toEqual([{ value: 3, label: 'Great' }, { value: 2, label: 'Okay' }, { value: 1, label: 'Not good' }])
  })
})

describe('screenshots with a message', () => {
  it('go up one by one against that message, and the count of those that failed comes back', async () => {
    const answers = [200, 500, 200]
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: answers.shift() }))
    const files = [{ file: new Blob(['a']) }, { file: new Blob(['b']) }, { file: new Blob(['c']) }]
    expect(await uploadAll('t1', 'm7', files)).toBe(1)
    expect(globalThis.fetch).toHaveBeenCalledTimes(3)
    for (const call of globalThis.fetch.mock.calls) {
      expect(call[0]).toBe('/api/auth/tickets/t1/messages/m7/attachments')
      expect(call[1].method).toBe('POST')
      expect(call[1].body).toBeInstanceOf(FormData)
    }
  })

  it('a request that never arrives counts as failed', async () => {
    globalThis.fetch = vi.fn(async () => { throw new Error('offline') })
    expect(await uploadAll('t1', 'm7', [{ file: new Blob(['a']) }])).toBe(1)
  })
})
