// (2026-12-09, plan D1) the streamed door: real progress, the same answer, never a turn sent twice
import { describe, it, expect, vi } from 'vitest'
import { converseTurnStreamed, sseEventOf, CONVERSE_STREAM_ENDPOINT, CONVERSE_ENDPOINT } from './converseClient'

const STATE = { history: [], working: null }
const RESULT = { ok: true, disposition: 'answer', reply: 'Built it.', turn: 't1', envelope: { ops: [] } }

function sseResponse(chunks, { status = 200, type = 'text/event-stream' } = {}) {
  const enc = new TextEncoder()
  let i = 0
  return {
    ok: status >= 200 && status < 300, status,
    headers: { get: (h) => (h.toLowerCase() === 'content-type' ? type : null) },
    body: { getReader: () => ({ read: async () => (i < chunks.length ? { value: enc.encode(chunks[i++]), done: false } : { value: undefined, done: true }) }) },
    json: async () => RESULT,
  }
}
const ev = (kind, data) => `event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`

describe('converseTurnStreamed', () => {
  it('reports every stage and answers exactly as the plain door would', async () => {
    const stages = []
    const fetchImpl = vi.fn(async () => sseResponse([': open\n\n', ev('stage', { stage: 'matching' }),
      ev('stage', { stage: 'writing', lane: 'js', written: 1200 }).slice(0, 20), ev('stage', { stage: 'writing', lane: 'js', written: 1200 }).slice(20),
      ': ping\n\n', ev('result', RESULT)]))
    const r = await converseTurnStreamed({ message: 'x', state: STATE, fetchImpl, onStage: (s) => stages.push(s) })
    expect(fetchImpl.mock.calls[0][0]).toBe(CONVERSE_STREAM_ENDPOINT)
    expect(stages).toEqual([{ stage: 'matching' }, { stage: 'writing', lane: 'js', written: 1200 }])
    expect(r.ok).toBe(true)
    expect(r.reply).toBe('Built it.')
  })

  it('falls back to the plain door ONLY on 404/405 (no turn ran)', async () => {
    const plain = sseResponse([], { type: 'application/json' })
    const fetchImpl = vi.fn(async (url) => (url === CONVERSE_STREAM_ENDPOINT ? { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) } : plain))
    const r = await converseTurnStreamed({ message: 'x', state: STATE, fetchImpl })
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual([CONVERSE_STREAM_ENDPOINT, CONVERSE_ENDPOINT])
    expect(r.ok).toBe(true)
  })

  it('CONTROL: a 429 is answered from that response, never re-sent', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 429, headers: { get: (h) => (h === 'Retry-After' ? '30' : null) }, json: async () => ({ detail: 'Slow down' }) }))
    const r = await converseTurnStreamed({ message: 'x', state: STATE, fetchImpl })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(r.gate).toBe('http:429')
    expect(r.retryAfterS).toBe(30)
  })

  it('a stream that ends with no result is an unreadable answer, not a crash', async () => {
    const fetchImpl = vi.fn(async () => sseResponse([ev('stage', { stage: 'reading' })]))
    const r = await converseTurnStreamed({ message: 'x', state: STATE, fetchImpl })
    expect(r.ok).toBe(false)
    expect(r.gate).toBe('converse:unreadable')
  })

  it('a dock callback that throws never costs the turn', async () => {
    const fetchImpl = vi.fn(async () => sseResponse([ev('stage', { stage: 'reading' }), ev('result', RESULT)]))
    const r = await converseTurnStreamed({ message: 'x', state: STATE, fetchImpl, onStage: () => { throw new Error('x') } })
    expect(r.ok).toBe(true)
  })

  it('reads one SSE block, skipping comments', () => {
    expect(sseEventOf(': ping')).toBe(null)
    expect(sseEventOf('event: stage\ndata: {"stage":"checking"}')).toEqual({ kind: 'stage', data: { stage: 'checking' } })
    expect(sseEventOf('event: stage\ndata: {bad')).toBe(null)
  })
})
