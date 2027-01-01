// "Not now" to "Allow AI features to use your content?" (components/AiConsentSheet.jsx) is an answer. The request comes back refused (428 with
// a code of its own), and whoever sent it goes back to how it was: until 2026-12-31 each said that something had failed and to try again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { CONSENT_CODE, isNotNow } from '../../../lib/aiConsent'
import useJ2CoachChat from '../hooks/useJ2CoachChat'
import useJ2CoachReviews from '../hooks/useJ2CoachReviews'
import useJ2EODRecaps from '../hooks/useJ2EODRecaps'
import usePreTradeVerdict from '../hooks/usePreTradeVerdict'
import useTradeReview from '../hooks/useTradeReview'
import { forgetOutliving } from '../hooks/useOutliving'
import { transcribeFailureSentence } from '../components/VoiceInputButton'
import { planAiChanges } from './aiActions'
import { FAILURE_COPY, failureText, postJson } from './builtWidgets'
import { whyNot } from './coachWords'
import { requestAutofill } from './propertyAutofill'
import { sendJson } from './sendJson'
import { NOT_SENT_SENTENCE, summarizeVoiceJob, transcribeRecording } from './voiceNote'
import { streamWritingHelp } from './writingHelpStream'

const DETAIL = { code: CONSENT_CODE, providers: ['Anthropic'] }
let detail
let lists
const asked = []
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const wrapper = ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>{children}</SWRConfig>
const use = (hook) => renderHook(hook, { wrapper }).result
const failsWith = (promise) => promise.then(() => null, (e) => e)
beforeEach(() => {
  detail = DETAIL
  lists = { messages: [], reviews: [], recaps: [] }
  asked.length = 0
  forgetOutliving()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (init?.method === 'POST') { asked.push([String(url), init.body ?? null]); return json({ detail }, 428) }
    return json(lists)
  }))
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('is known by its code, never by the status alone', async () => {
  expect([isNotNow(DETAIL), isNotNow({ code: 'busy' }), isNotNow('ai_consent_required'), isNotNow(null), isNotNow(undefined)]).toEqual([true, false, false, false, false])
  const e = await failsWith(sendJson('/x'))
  expect([e.status, e.notNow, whyNot(e, 'It failed.')]).toEqual([428, true, null])
  detail = 'If-Match is required'
  const other = await failsWith(sendJson('/x'))
  expect([other.status, other.notNow, whyNot(other, 'It failed.')]).toEqual([428, false, 'It failed.'])
})

describe('Compass says nothing', () => {
  it('to a review of one trade, asked for or written again', async () => {
    const it = use(() => useTradeReview('acc-1', 't-1'))
    await act(async () => { await it.current.generate() })
    await act(async () => { await it.current.regenerate('r-1') })
    expect(asked.map((a) => a[0].split('/trade-reviews/')[1])).toEqual(['generate', 'r-1/regenerate'])
    expect([it.current.isLoading, it.current.error]).toEqual([false, null])
    detail = 'x'
    await act(async () => { await it.current.generate() })
    expect(it.current.error).toBe("Compass couldn't review this trade. Try again.")
  })
  it('to a check before a trade', async () => {
    const it = use(() => usePreTradeVerdict('acc-1'))
    await act(async () => { expect(await it.current.run({ symbol: 'NVDA' })).toBeNull() })
    expect([it.current.isLoading, it.current.error, it.current.verdict]).toEqual([false, null, null])
    detail = 'x'
    await act(async () => { await it.current.run({ symbol: 'NVDA' }) })
    expect(it.current.error).toBe("Compass couldn't grade this trade. Try again.")
  })
  it('in the chat, and the words go back into the box even when they were said once before', async () => {
    lists.messages = [{ id: 1, role: 'user', content: 'Why?' }, { id: 2, role: 'assistant', content: 'You chased.' }]
    const it = use(() => useJ2CoachChat('acc-1'))
    await act(async () => { await Promise.resolve() })
    let kept
    await act(async () => { kept = await it.current.send('Why?') })
    expect([kept, it.current.error, it.current.isStreaming, it.current.sent]).toEqual([false, null, false, null])
    detail = 'x'
    await act(async () => { await it.current.send('And now?') })
    expect(it.current.error).toBe("Compass didn't respond. Try again.")
  })
  it.each([
    ['weekly-reviews', () => useJ2CoachReviews('acc-1'), '2026-12-21', '{"weekStart":"2026-12-21"}'],
    ['eod-recaps', () => useJ2EODRecaps('acc-1'), '2026-12-30', '{"day":"2026-12-30"}'],
  ])('to a review of a week or a day: %s', async (name, hook, day, body) => {
    const it = use(hook)
    expect((await failsWith(it.current.generate(day))).notNow).toBe(true)
    expect((await failsWith(it.current.generate())).notNow).toBe(true)
    expect((await failsWith(it.current.regenerate('w-1'))).notNow).toBe(true)
    const at = `/api/j2/accounts/acc-1/coach/${name}/`
    expect(asked).toEqual([[`${at}generate`, body], [`${at}generate`, null], [`${at}w-1/regenerate`, null]])
  })
})

it('a widget asked for in the member\'s own words: neither a failure nor a change in another tab', async () => {
  const got = await postJson('/ask', { question: 'win rate by setup' })
  expect(got).toMatchObject({ ok: false, code: 'not_now', message: '' })
  expect(failureText(got.code, got.message)).toBe('')
  detail = { code: 'missing_if_match' }
  expect(await postJson('/ask', { question: 'x' })).toMatchObject({ code: 'conflict', message: FAILURE_COPY.conflict })
})

describe('the Notebook', () => {
  it('a plan of changes, suggested values and writing help: says it by name, for the panel to go back to how it was', async () => {
    expect((await failsWith(planAiChanges('tag my notes'))).notNow).toBe(true)
    expect((await failsWith(requestAutofill('n-1'))).notNow).toBe(true)
    const help = () => streamWritingHelp({ noteId: 'n-1', choice: { action: 'summarize' }, scope: 'note', text: 'Bought NVDA.' })
    expect(await help()).toEqual({ ok: false, notNow: true })
    detail = 'x'
    expect((await failsWith(planAiChanges('tag my notes'))).notNow).toBe(false)
    expect((await failsWith(requestAutofill('n-1'))).notNow).toBe(false)
    expect(await help()).toEqual({ ok: false, error: 'Something went wrong writing that. Nothing was changed in your note.' })
  })
  it('a recording is kept, and that is what is said', async () => {
    const blob = new Blob(['x'], { type: 'audio/webm' })
    expect(await transcribeRecording({ blob, source: 'recording', jobId: 'j-1' })).toMatchObject({ ok: false, error: NOT_SENT_SENTENCE, jobId: 'j-1' })
    expect(await summarizeVoiceJob('j-1')).toMatchObject({ ok: false, error: NOT_SENT_SENTENCE })
    expect(transcribeFailureSentence(428, DETAIL).sentence).toBe('Nothing was added. Your recording is kept.')
    expect(transcribeFailureSentence(428, 'x').sentence).toBe("Couldn't transcribe that. Nothing was added. Your recording is kept.")
  })
})
