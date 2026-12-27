// What a member is told when the server refuses what they sent to support (2026-12-23): a limit is said as what it
// is, never as a connection problem.
import { describe, it, expect } from 'vitest'
import { SUPPORT_MESSAGE_MAX, SUPPORT_SUBJECT_MAX, TOO_MANY_LINE, refusalLine } from './supportLimits'

const res = (status, body) => ({
  ok: false, status, json: async () => { if (body === undefined) throw new Error('not JSON'); return body },
})

describe('refusalLine', () => {
  it('too many in an hour is said as that', async () => {
    expect(await refusalLine(res(429, { error: 'Rate limit exceeded: 10 per 1 hour' }))).toBe(TOO_MANY_LINE)
    expect(TOO_MANY_LINE).not.toMatch(/connection/i)
  })

  it('a 400 or 413 says the server’s own sentence, ended like one', async () => {
    expect(await refusalLine(res(400, { detail: 'Message must be 1-5000 characters' }))).toBe('Message must be 1-5000 characters.')
    expect(await refusalLine(res(413, { detail: 'Image must be under 5 MB.' }))).toBe('Image must be under 5 MB.')
  })

  it('gives nothing of its own otherwise: the caller says it did not send', async () => {
    expect(await refusalLine(res(500, { detail: 'Internal Server Error' }))).toBe('')
    expect(await refusalLine(res(400))).toBe('')                                          // not JSON
    expect(await refusalLine(res(400, { detail: [{ msg: 'field required' }] }))).toBe('')  // a list is not a sentence
    expect(await refusalLine(res(400, { detail: '   ' }))).toBe('')
    expect(await refusalLine(null)).toBe('')
  })

  it('the lengths the boxes stop at', () => {
    expect([SUPPORT_SUBJECT_MAX, SUPPORT_MESSAGE_MAX]).toEqual([200, 5000])
  })
})
