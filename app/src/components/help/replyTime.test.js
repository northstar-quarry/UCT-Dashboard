// When to expect an answer (2026-12-26): replyTime.js. One request, when a panel first opens, never at app start;
// no figure is the standing promise.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promiseUnderSend } from '../../lib/supportWords'
import { REPLY_TIME_URL, askReplyTime, replyTime, resetReplyTime, setReplyTime, useReplyTime } from './replyTime'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const STANDING = 'We read every one. We reply within one business day.'
const answers = (fn) => { globalThis.fetch = vi.fn(fn) }

beforeEach(() => { resetReplyTime(); answers(async () => json({ median_minutes: 170, sample: 12 })) })
afterEach(() => { cleanup(); resetReplyTime(); vi.restoreAllMocks() })

describe('the one request', () => {
  it('is the route the Support page reads, asked for plainly', async () => {
    const page = fs.readFileSync(path.join(HERE, '..', '..', 'pages', 'Support.jsx'), 'utf8')
    expect(page).toContain(`'${REPLY_TIME_URL}'`)
    await askReplyTime()
    expect(globalThis.fetch.mock.calls).toEqual([[REPLY_TIME_URL]])
  })

  it('⛔ nothing is asked for until something asks: loading the module requests nothing', () => {
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(replyTime()).toBeNull()
  })

  it('is made once, however many times it is asked for, and answers the figure', async () => {
    const [a, b] = await Promise.all([askReplyTime(), askReplyTime()])
    expect(a).toEqual({ median_minutes: 170, sample: 12 })
    expect(b).toBe(a)
    await askReplyTime()
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(replyTime()).toEqual({ median_minutes: 170, sample: 12 })
    expect(promiseUnderSend(replyTime())).toBe('We read every one. We usually reply in about 3 hours.')
  })
})

describe('⛔ no figure is the standing promise', () => {
  it.each([
    ['no answer at all', async () => { throw new TypeError('Failed to fetch') }],
    ['a server that is not ready', async () => json({ detail: 'starting' }, 503)],
    ['a server from before the figure existed', async () => json({ detail: 'Not found' }, 404)],
    ['signed out', async () => json({ detail: 'Not authenticated' }, 401)],
    ['an answer with no figure in it', async () => json({ median_minutes: null, sample: 0 })],
    ['an answer that is not a figure', async () => json({ median_minutes: 'soon', sample: 9 })],
    ['an answer that is not JSON', async () => new Response('<html>', { status: 200 })],
  ])('%s', async (_name, fn) => {
    answers(fn)
    await expect(askReplyTime()).resolves.toBeNull()
    expect(replyTime()).toBeNull()
    expect(promiseUnderSend(replyTime())).toBe(STANDING)
    // and it is not asked for again while this page is loaded
    await askReplyTime()
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('too few answered conversations to quote a figure: the standing promise, in the Support page\'s own words', async () => {
    answers(async () => json({ median_minutes: 20, sample: 3 }))
    await askReplyTime()
    expect(promiseUnderSend(replyTime())).toBe(STANDING)
  })
})

describe('a panel that is open', () => {
  it('asks as it opens, says the standing promise meanwhile, and follows the figure when it arrives', async () => {
    let answer
    answers(() => new Promise((resolve) => { answer = resolve }))
    const { result } = renderHook(() => useReplyTime())
    expect(result.current).toBeNull()
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1))
    await act(async () => { answer(json({ median_minutes: 45, sample: 30 })) })
    await waitFor(() => expect(result.current).toEqual({ median_minutes: 45, sample: 30 }))
    expect(promiseUnderSend(result.current)).toBe('We read every one. We usually reply in under an hour.')
  })

  it('the next panel reads what the first one learned: no second request', async () => {
    const first = renderHook(() => useReplyTime())
    await waitFor(() => expect(first.result.current).not.toBeNull())
    first.unmount()
    const second = renderHook(() => useReplyTime())
    expect(second.result.current).toEqual({ median_minutes: 170, sample: 12 })
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('a test that says the answer is in already makes no request at all', async () => {
    setReplyTime(null)
    const { result } = renderHook(() => useReplyTime())
    await act(async () => { await Promise.resolve() })
    expect(result.current).toBeNull()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})
