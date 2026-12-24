import { describe, it, expect, vi, afterEach } from 'vitest'
import { wrapFetch, currentRequest, settleConsent, requestConsent, consentRefusal } from './aiConsent'
import { readTrail, resetTrail } from './reportTrail'

const refusal = () => new Response(JSON.stringify({ detail: { code: 'ai_consent_required', providers: [{ name: 'Anthropic', what: 'x' }] } }),
  { status: 428, headers: { 'Content-Type': 'application/json' } })
const ok = (body = { answer: 1 }) => new Response(JSON.stringify(body), { status: 200 })

afterEach(() => { if (currentRequest()) settleConsent(false) })

describe('AI consent fetch wrapper', () => {
  it('passes every other answer through untouched and opens nothing', async () => {
    const raw = vi.fn(async () => ok())
    const r = await wrapFetch(raw)('/api/ai-search', { method: 'POST' })
    expect(r.status).toBe(200)
    expect(raw).toHaveBeenCalledTimes(1)
    expect(currentRequest()).toBeNull()
  })

  it('a 428 ai_consent_required opens the sheet; Allow sends the same request again', async () => {
    const raw = vi.fn().mockResolvedValueOnce(refusal()).mockResolvedValueOnce(ok({ answer: 2 }))
    const p = wrapFetch(raw)('/api/ai-search', { method: 'POST', body: '{"q":"hi"}' })
    await vi.waitFor(() => expect(currentRequest()).not.toBeNull())
    expect(currentRequest().providers[0].name).toBe('Anthropic')
    settleConsent(true)
    const r = await p
    expect(await r.json()).toEqual({ answer: 2 })
    expect(raw).toHaveBeenCalledTimes(2)
    expect(raw.mock.calls[1]).toEqual(['/api/ai-search', { method: 'POST', body: '{"q":"hi"}' }])
  })

  it('Not now hands the 428 back and sends nothing more', async () => {
    const raw = vi.fn().mockResolvedValueOnce(refusal())
    const p = wrapFetch(raw)('/api/ai-search', { method: 'POST' })
    await vi.waitFor(() => expect(currentRequest()).not.toBeNull())
    settleConsent(false)
    const r = await p
    expect(r.status).toBe(428)
    expect(raw).toHaveBeenCalledTimes(1)
  })

  it('a 428 that is not the consent code is not intercepted', async () => {
    const other = new Response(JSON.stringify({ detail: 'precondition' }), { status: 428 })
    expect(await consentRefusal(other)).toBeNull()
  })

  it('requests refused together share one sheet', async () => {
    const a = requestConsent({ providers: [] })
    const b = requestConsent({ providers: [] })
    expect(a).toBe(b)
    settleConsent(true)
    expect(await a).toBe(true)
  })

  it('leaves other origins alone', async () => {
    const raw = vi.fn(async () => refusal())
    const r = await wrapFetch(raw)('https://example.com/api/ai-search')
    expect(r.status).toBe(428)
    expect(currentRequest()).toBeNull()
  })
})

// Help, Release 2: the same wrapper keeps the short list of failed requests a problem report carries
// (lib/reportTrail.js). Pathname and status only; the answer the caller gets is untouched.
describe('the fetch wrapper notes failed requests for a report', () => {
  const failed = () => readTrail().failed.map((r) => [r.path, r.status])
  const status = (code) => new Response('{}', { status: code })

  it('an answer that is not ok is noted with its status, and handed back as it came', async () => {
    resetTrail()
    const answer = status(502)
    const raw = vi.fn(async () => answer)
    const r = await wrapFetch(raw)('/api/bars/NVDA?tf=D&bars=5000', { method: 'GET' })
    expect(r).toBe(answer)
    expect(r.bodyUsed).toBe(false)
    expect(failed()).toEqual([['/api/bars/NVDA', 502]])
  })

  it('an ok answer is not noted', async () => {
    resetTrail()
    await wrapFetch(vi.fn(async () => ok()))('/api/live-prices?tickers=NVDA')
    expect(failed()).toEqual([])
  })

  it('a request that never got an answer is noted as 0, and the caller still gets the error', async () => {
    resetTrail()
    const boom = new TypeError('Failed to fetch')
    const raw = vi.fn(async () => { throw boom })
    await expect(wrapFetch(raw)('/api/quote?sym=AMD')).rejects.toBe(boom)
    expect(failed()).toEqual([['/api/quote', 0]])
  })

  it('a request the page itself cancelled is not a failure', async () => {
    resetTrail()
    const aborted = Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' })
    await expect(wrapFetch(vi.fn(async () => { throw aborted }))('/api/ticker-search?q=nv')).rejects.toBe(aborted)
    expect(failed()).toEqual([])
  })

  it("never notes the error reporter's own request or the page counter, even when they fail", async () => {
    resetTrail()
    const wrapped = wrapFetch(vi.fn(async () => status(500)))
    await wrapped('/api/client-errors', { method: 'POST' })
    await wrapped('/api/auth/track', { method: 'POST' })
    expect(failed()).toEqual([])
    // CONTROL: the same wrapper does note another path
    await wrapped('/api/auth/me')
    expect(failed()).toEqual([['/api/auth/me', 500]])
  })

  it('reads the path of a Request object, without its query', async () => {
    resetTrail()
    const req = new Request(new URL('/api/j2/notes?search=private', window.location.href), { method: 'GET' })
    await wrapFetch(vi.fn(async () => status(404)))(req)
    expect(failed()).toEqual([['/api/j2/notes', 404]])
    expect(JSON.stringify(readTrail())).not.toContain('private')
  })

  it('another origin is left alone: nothing is noted', async () => {
    resetTrail()
    await wrapFetch(vi.fn(async () => status(500)))('https://example.com/api/thing')
    expect(failed()).toEqual([])
  })

  it('after Allow, the second send is noted too when it fails', async () => {
    resetTrail()
    const raw = vi.fn().mockResolvedValueOnce(refusal()).mockResolvedValueOnce(status(503))
    const p = wrapFetch(raw)('/api/ai-search', { method: 'POST' })
    await vi.waitFor(() => expect(currentRequest()).not.toBeNull())
    settleConsent(true)
    expect((await p).status).toBe(503)
    expect(failed()).toEqual([['/api/ai-search', 428], ['/api/ai-search', 503]])
  })
})
