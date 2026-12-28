import { beforeEach, describe, it, expect, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import useJ2CoachChat from './useJ2CoachChat'

const BASE = '/api/j2/accounts/acc1/coach/chat'
let messages      // what the server holds
let answer        // the reply to a message
const posts = []
const stream = (events, before) => async () => {
  before?.()
  const chunks = events.map((e) => new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`))
  return { ok: true, body: { getReader: () => ({ read: async () => (chunks.length ? { value: chunks.shift(), done: false } : { done: true }) }) } }
}
const wrapper = ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>{children}</SWRConfig>
const start = async () => {
  const { result } = renderHook(() => useJ2CoachChat('acc1'), { wrapper })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  return result
}
beforeEach(() => {
  messages = []
  posts.length = 0
  answer = stream([{ type: 'token', text: 'Hi' }, { type: 'complete' }])
  vi.spyOn(console, 'error').mockImplementation(() => {})
  globalThis.fetch = vi.fn(async (url, opts) => {
    if (opts?.method === 'POST') { posts.push([String(url).replace(BASE, ''), JSON.parse(opts.body || 'null')]); return answer(url) }
    return { ok: true, json: async () => (String(url).includes('/status') ? { enabled: true, rate_limit_remaining: 50 } : { messages }) }
  })
})
const say = async (result, words) => { let out; await act(async () => { out = await result.current.send(words) }); return out }

describe('useJ2CoachChat', () => {
  it('sends the words, keeps them in `sent` until the answer is complete, and then has the server’s list', async () => {
    let release
    answer = async () => { await new Promise((resolve) => { release = resolve }); return stream([{ type: 'token', text: 'You ' }, { type: 'token', text: 'chased' }, { type: 'complete' }], () => { messages = [{ id: 1, role: 'user', content: 'Why?' }, { id: 2, role: 'assistant', content: 'You chased' }] })() }
    const result = await start()
    let done
    act(() => { done = result.current.send('  Why? ') })
    await waitFor(() => expect(result.current.sent).toBe('Why?'))
    expect(result.current.isStreaming).toBe(true)
    let ok
    await act(async () => { release(); ok = await done })
    expect(ok).toBe(true)
    expect(posts).toEqual([['/stream', { message: 'Why?' }]])
    expect(result.current).toMatchObject({ sent: null, isStreaming: false, streamingTokens: '', error: null })
    expect(result.current.messages.map((m) => m.content)).toEqual(['Why?', 'You chased'])
  })

  it.each([
    ['rate_limited', 'Daily limit reached. You can write again after midnight, New York time.'], ['cost_capped', 'Compass has reached its limit for today. It will be back tomorrow.'],
    ['POPULATION_DAILY_LIMIT_REACHED', 'Compass has reached its limit for today. It will be back tomorrow.'], ['turn_budget_exceeded', 'This took Compass too long to work through. Ask a smaller part of it.'],
    ['constructor', "Compass didn't respond. Try again."], ['something_new', "Compass didn't respond. Try again."],
  ])('a refusal says why in words: %s', async (code, words) => {
    answer = stream([{ type: 'error', code, message: 'raw server text' }])
    const result = await start()
    await say(result, 'Hello')
    expect(result.current.error).toBe(words)
  })

  it('gives the words back only when the server did not keep them', async () => {
    const result = await start()
    answer = stream([{ type: 'error', code: 'rate_limited' }])
    expect(await say(result, 'Lost?')).toBe(false)
    answer = stream([{ type: 'error', code: 'turn_budget_exceeded' }], () => { messages = [{ id: 1, role: 'user', content: 'Kept' }] })
    expect(await say(result, 'Kept')).toBe(true)
  })

  it('a line that breaks says that Compass did not answer, never a code', async () => {
    answer = async () => ({ ok: false, status: 502, json: async () => { throw new Error('html') } })
    const result = await start()
    expect(await say(result, 'Hello')).toBe(false)
    expect(result.current.error).toBe("Compass didn't respond. Try again.")
    expect(result.current.isStreaming).toBe(false)
  })

  it('Compass turned off for the account: says that, not to try again, and gives the words back', async () => {
    answer = async () => ({ ok: false, status: 403, json: async () => ({ detail: 'Compass is disabled for this account' }) })
    const result = await start()
    expect(await say(result, 'Hello')).toBe(false)
    expect(result.current.error).toBe('Compass is turned off for this account. Turn it on in the menu at the top, under Account settings.')
  })

  it('gives the words back when the list cannot be read either', async () => {
    const result = await start()
    const read = globalThis.fetch.getMockImplementation()
    globalThis.fetch.mockImplementation(async (url, opts) => (opts?.method === 'POST' ? read(url, opts) : { ok: false, status: 500, json: async () => ({}) }))
    answer = async () => { throw new TypeError('Failed to fetch') }
    expect(await say(result, 'Hello')).toBe(false)
    expect(result.current.error).toBe("Compass didn't respond. Try again.")
  })

  it('holds the question that Compass asks before it changes something', async () => {
    answer = stream([{ type: 'tool_call_pending', message_id: 'm1', tool_call_id: 't1', name: 'mute_setup', args: {}, preview: { narration: 'Mute Flag' } }])
    const result = await start()
    await say(result, 'Mute it')
    expect(result.current.pendingAction).toMatchObject({ message_id: 'm1', tool_call_id: 't1', preview: { narration: 'Mute Flag' } })
    answer = stream([{ type: 'complete' }])
    await act(async () => { await result.current.confirm('m1', 't1') })
    expect(posts.at(-1)).toEqual(['/confirm', { message_id: 'm1', tool_call_id: 't1' }])
    expect(result.current.pendingAction).toBeNull()
  })

  it('Clear and Skip answer whether they worked', async () => {
    const result = await start()
    answer = async () => ({ ok: true })
    let out
    await act(async () => { out = [await result.current.forgetAll(), await result.current.skipOnboarding()] })
    expect(out).toEqual([true, true])
    expect(posts).toEqual([['/forget', { all: true }], ['/skip_onboarding', null]])
    answer = async () => ({ ok: false, status: 500 })
    await act(async () => { out = [await result.current.forgetAll(), await result.current.skipOnboarding()] })
    expect(out).toEqual([false, false])
  })
})
