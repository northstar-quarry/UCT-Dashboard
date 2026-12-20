import { describe, it, expect, vi, afterEach } from 'vitest'
import { wrapFetch, currentRequest, settleConsent, requestConsent, consentRefusal } from './aiConsent'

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
