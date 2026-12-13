// ⭐⭐ (2026-12-12, live check LC02/LC03) one quiet resend of a converse turn the APP never answered.
import { describe, it, expect } from 'vitest'
import { converseTurn, resendWaitMs, RESEND_WAIT_MS, STOPPED_GATE } from './converseClient'
import { newAuthoringState } from './authoringState'

const OK = { ok: true, disposition: 'change', reply: 'Built.', turn: 'patch', envelope: { ops: [] } }

function resp(status, body = {}, headers = {}) {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return { status, ok: status >= 200 && status < 300, headers: { get: (k) => h.get(String(k).toLowerCase()) ?? null },
    json: async () => body }
}

/** A fetch that answers from a script; each entry is a response or an Error to throw. */
function scripted(...answers) {
  const sent = []
  const fetchImpl = async (url, init) => {
    sent.push({ url, body: init.body })
    const next = answers.shift()
    if (next instanceof Error) throw next
    return next
  }
  return { fetchImpl, sent }
}

const slept = []
const sleep = async (ms) => { slept.push(ms) }
const turn = (fetchImpl, extra = {}) => converseTurn({ message: 'RSI 14', state: newAuthoringState(), fetchImpl, sleep, ...extra })

describe('converseTurn resends once when the app never answered', () => {
  it('a gateway 502 (no X-UCT-App) is resent once, the same body, after a short wait', async () => {
    slept.length = 0
    const { fetchImpl, sent } = scripted(resp(502), resp(200, OK))
    const r = await turn(fetchImpl)
    expect(r.ok).toBe(true)
    expect(sent.length).toBe(2)
    expect(sent[1].body).toBe(sent[0].body)
    expect(slept).toEqual([RESEND_WAIT_MS])
  })

  it('a dropped connection is resent once', async () => {
    const { fetchImpl, sent } = scripted(new TypeError('Failed to fetch'), resp(200, OK))
    expect((await turn(fetchImpl)).ok).toBe(true)
    expect(sent.length).toBe(2)
  })

  it('the app\'s drain 503 + Retry-After waits what it asks (capped) and is resent', async () => {
    slept.length = 0
    const { fetchImpl, sent } = scripted(resp(503, {}, { 'Retry-After': '2', 'X-UCT-App': '1' }), resp(200, OK))
    expect((await turn(fetchImpl)).ok).toBe(true)
    expect(sent.length).toBe(2)
    expect(slept).toEqual([2000])
  })

  it('only ONCE: a second failure is the member\'s answer', async () => {
    const { fetchImpl, sent } = scripted(resp(502), resp(502))
    const r = await turn(fetchImpl)
    expect(r.ok).toBe(false)
    expect(r.gate).toBe('http:502')
    expect(sent.length).toBe(2)
    const dropped = scripted(new TypeError('x'), new TypeError('x'))
    expect((await turn(dropped.fetchImpl)).gate).toBe('network')
    expect(dropped.sent.length).toBe(2)
  })

  it('never resends an answer of the app\'s: a stamped 502/503, a 429, a 500, a 504, a refusal', async () => {
    for (const r0 of [resp(502, { detail: 'x' }, { 'X-UCT-App': '1' }), resp(503, {}, { 'X-UCT-App': '1' }),
      resp(429, {}, { 'Retry-After': '5' }), resp(500), resp(504), resp(200, { ok: false, gate: 'cost:user' })]) {
      const { fetchImpl, sent } = scripted(r0, resp(200, OK))
      const r = await turn(fetchImpl)
      expect(r.ok).toBe(false)
      expect(sent.length).toBe(1)
    }
  })

  it('the member\'s Stop is never resent, before or during the wait', async () => {
    const ctl = new AbortController()
    ctl.abort()
    const before = scripted(Object.assign(new Error('Aborted'), { name: 'AbortError' }), resp(200, OK))
    expect((await turn(before.fetchImpl, { signal: ctl.signal })).gate).toBe(STOPPED_GATE)
    expect(before.sent.length).toBe(1)

    const during = new AbortController()
    const waiting = scripted(resp(502), resp(200, OK))
    const r = await turn(waiting.fetchImpl, { signal: during.signal, sleep: () => { during.abort(); return new Promise(() => {}) } })
    expect(r.gate).toBe(STOPPED_GATE)
    expect(waiting.sent.length).toBe(1)
  })

  it('resendWaitMs: the rule on its own', () => {
    expect(resendWaitMs(undefined, true)).toBe(RESEND_WAIT_MS)
    expect(resendWaitMs(resp(502), false)).toBe(RESEND_WAIT_MS)
    expect(resendWaitMs(resp(503), false)).toBe(RESEND_WAIT_MS)
    expect(resendWaitMs(resp(503, {}, { 'Retry-After': '60' }), false)).toBe(5000)
    expect(resendWaitMs(resp(502, {}, { 'X-Site-Edge-Retry': '1' }), false)).toBe(null)
    expect(resendWaitMs(resp(200), false)).toBe(null)
  })
})
