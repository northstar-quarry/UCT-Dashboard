import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import useJ2CoachChat from './useJ2CoachChat'
import { forgetOutliving } from './useOutliving'

const BASE = '/api/j2/accounts/acc1/coach/chat'
let messages      // what the server holds
let more          // … and older ones than those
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
  forgetOutliving()
  messages = []
  more = false
  posts.length = 0
  answer = stream([{ type: 'token', text: 'Hi' }, { type: 'complete' }])
  vi.spyOn(console, 'error').mockImplementation(() => {})
  globalThis.fetch = vi.fn(async (url, opts) => {
    if (opts?.method === 'POST') { posts.push([String(url).replace(BASE, ''), JSON.parse(opts.body || 'null')]); return answer(url) }
    return { ok: true, json: async () => (String(url).includes('/status') ? { enabled: true, rate_limit_remaining: 50 } : { messages, has_more: more }) }
  })
})
afterEach(() => { vi.useRealTimers() })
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

  it('says that there are older messages than the ones it has', async () => {
    messages = [{ id: 9, role: 'user', content: 'Now' }]; more = true
    expect((await start()).current).toMatchObject({ hasMore: true, messages })
  })

  it('an answer that breaks off is not one: says so', async () => {
    const result = await start()
    answer = stream([{ type: 'token', text: 'You ' }], () => { messages = [{ id: 1, role: 'user', content: 'Why?' }] })
    expect(await say(result, 'Why?')).toBe(true)
    expect(result.current).toMatchObject({ error: "Compass didn't respond. Try again.", isStreaming: false })
  })

  it('a line that has died does not hold up the chat for good', async () => {
    const result = await start()
    vi.useFakeTimers()
    let signal
    globalThis.fetch.mockImplementationOnce((_, opts) => { signal = opts.signal; return new Promise((_go, fail) => signal.addEventListener('abort', () => fail(new DOMException('gone', 'AbortError')))) })
    act(() => { result.current.send('Why?') })
    await act(async () => { await vi.advanceTimersByTimeAsync(119_000) })
    expect([result.current.isStreaming, signal.aborted]).toEqual([true, false])
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(signal.aborted).toBe(true)
    expect(result.current).toMatchObject({ isStreaming: false, error: "Compass didn't respond. Try again." })
  })

  it('what it writes after it has looked something up is a new paragraph', async () => {
    const result = await start()
    let go
    answer = async () => {
      const line = await stream([{ type: 'token', text: 'Let me look.' }, { type: 'tool_call', name: 'get_aggregates' }, { type: 'tool_call', name: 'list_recent_trades' }, { type: 'token', text: 'You won' }, { type: 'complete' }])()
      const { read } = line.body.getReader()
      let n = 0
      return { ok: true, body: { getReader: () => ({ read: async () => { n += 1; if (n === 5) await new Promise((resolve) => { go = resolve }); return read() } }) } }
    }
    let done
    act(() => { done = result.current.send('Why?') })
    await waitFor(() => expect(result.current.streamingTokens).toBe('Let me look.\n\nYou won'))
    await act(async () => { go(); await done })
  })

  it('the list read again while an answer is being written shows nothing twice', async () => {
    messages = [{ id: 1, role: 'user', content: 'Hi' }, { id: 2, role: 'assistant', content: 'Hello' }]
    const result = await start()
    let go
    answer = async () => { await new Promise((resolve) => { go = resolve }); return stream([{ type: 'token', text: 'You' }, { type: 'complete' }])() }
    let done
    act(() => { done = result.current.send('Why?') })
    messages = [...messages, { id: 3, role: 'user', content: 'Why?' }, { id: 4, role: 'assistant', content: 'Let me look.' }]
    await act(async () => { await result.current.refresh() })
    expect(result.current.messages.map((m) => m.id)).toEqual([1, 2])
    expect(result.current.sent).toBe('Why?')
    await act(async () => { go(); await done })
    expect(result.current.messages.map((m) => m.id)).toEqual([1, 2, 3, 4])
    expect(result.current.sent).toBeNull()
  })

  it('an answer goes on while the chat is closed: opened again it is still being written, and then there', async () => {
    const wrap = ({ children }) => children      // one and the same store for both
    const first = renderHook(() => useJ2CoachChat('acc1'), { wrapper: wrap })
    await waitFor(() => expect(first.result.current.isLoading).toBe(false))
    let go
    answer = async () => { await new Promise((resolve) => { go = resolve }); return stream([{ type: 'token', text: 'You' }, { type: 'complete' }], () => { messages = [{ id: 1, role: 'user', content: 'Why?' }, { id: 2, role: 'assistant', content: 'You' }] })() }
    let done
    act(() => { done = first.result.current.send('Why?') })
    first.unmount()
    const again = renderHook(() => useJ2CoachChat('acc1'), { wrapper: wrap })
    const other = renderHook(() => useJ2CoachChat('acc2'), { wrapper: wrap })
    expect(again.result.current).toMatchObject({ isStreaming: true, sent: 'Why?' })
    expect(other.result.current).toMatchObject({ isStreaming: false, sent: null })
    await act(async () => { go(); await done })
    await waitFor(() => expect(again.result.current).toMatchObject({ isStreaming: false, sent: null }))
    expect(again.result.current.messages.map((m) => m.content)).toEqual(['Why?', 'You'])
  })

  describe('what Compass asks before it changes something', () => {
    const call = (id, status = 'pending_confirm') => ({ id, name: 'mute_setup', args: {}, status, preview: { narration: `Mute ${id}` } })
    const asked = (...calls) => [{ id: 'u1', role: 'user', content: 'Mute them' }, { id: 'm1', role: 'assistant', content: 'Shall I?', tool_calls: calls }]
    const card = (result) => result.current.pendingAction?.preview.narration ?? null

    it('is held until it is answered', async () => {
      const result = await start()
      answer = stream([{ type: 'tool_call_pending', message_id: 'm1', tool_call_id: 't1', name: 'mute_setup', args: {}, preview: { narration: 'Mute t1' } }, { type: 'complete', awaiting_confirm: true }], () => { messages = asked(call('t1')) })
      await say(result, 'Mute them')
      expect(result.current.pendingAction).toEqual({ message_id: 'm1', tool_call_id: 't1', name: 'mute_setup', args: {}, preview: { narration: 'Mute t1' } })
      answer = stream([{ type: 'complete' }], () => { messages = asked(call('t1', 'confirmed')) })
      await act(async () => { await result.current.confirm('m1', 't1') })
      expect(posts.at(-1)).toEqual(['/confirm', { message_id: 'm1', tool_call_id: 't1' }])
      expect(result.current.pendingAction).toBeNull()
    })
    it('is there again when the chat is opened again', async () => {
      messages = asked(call('t1'))
      expect(card(await start())).toBe('Mute t1')
    })
    it('two things are asked one after the other', async () => {
      messages = asked(call('t1'), call('t2'))
      const result = await start()
      expect(card(result)).toBe('Mute t1')
      answer = stream([{ type: 'token', text: 'Muted.' }, { type: 'complete' }], () => { messages = [...asked(call('t1', 'confirmed'), call('t2')), { id: 'x', role: 'tool', tool_results: [] }, { id: 'm2', role: 'assistant', content: 'Muted.' }] })
      await act(async () => { await result.current.confirm('m1', 't1') })
      expect(card(result)).toBe('Mute t2')
    })
    it('stays when the answer did not get through', async () => {
      messages = asked(call('t1'))
      const result = await start()
      answer = async () => { throw new TypeError('Failed to fetch') }
      await act(async () => { await result.current.cancel('m1', 't1') })
      expect(result.current.error).toBe("Compass didn't respond. Try again.")
      expect(card(result)).toBe('Mute t1')
    })
    it('is over once the member has said something else', async () => {
      messages = [...asked(call('t1')), { id: 'u2', role: 'user', content: 'How was my week?' }]
      expect(card(await start())).toBeNull()
    })
    it('is not shown without its words, which older ones do not have', async () => {
      messages = asked({ ...call('t1'), preview: undefined })
      expect(card(await start())).toBeNull()
    })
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
