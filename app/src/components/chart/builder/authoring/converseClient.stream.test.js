// (2026-12-25, speed census) THE TURN SAID AS IT GOES: a caller that listens (`onEvent`) asks the stream door, hears each
// event before the answer, and gets exactly the answer the plain door gives. A caller that does not listen, the build's
// switch off, a server that does not stream and a server without the door all get the plain turn they always got.
import { describe, it, expect } from 'vitest'
import { converseTurn, readTurnStream, turnStreamEnabled, CONVERSE_ENDPOINT, CONVERSE_STREAM_ENDPOINT, RESEND_WAIT_MS, STOPPED_GATE } from './converseClient'
import { newAuthoringState } from './authoringState'

const SCRIPT = { name: 'EMA', source: "indicator({ name: 'EMA' })", data: [], round: 0 }
const OK = { ok: true, disposition: 'answer', reply: 'An EMA line.', turn: 'js', script: SCRIPT,
  envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, ops: [], disposition: 'answer', reply: 'An EMA line.' } }

const enc = new TextEncoder()
const line = (ev) => `data: ${JSON.stringify(ev)}\n\n`

/** A streamed answer cut into the given pieces (cuts land mid-event on purpose). */
function sse(pieces, { status = 200 } = {}) {
  const body = new ReadableStream({ start(c) { for (const p of pieces) c.enqueue(enc.encode(p)); c.close() } })
  return { status, ok: status >= 200 && status < 300, body,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null) },
    json: async () => { throw new Error('a stream is not JSON') } }
}
function json(status, body) {
  return { status, ok: status >= 200 && status < 300, headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => body }
}
function scripted(...answers) {
  const sent = []
  const fetchImpl = async (url, init) => {
    sent.push({ url, init })
    const next = answers.shift()
    if (next instanceof Error) throw next
    return next
  }
  return { fetchImpl, sent }
}
const slept = []
const sleep = async (ms) => { slept.push(ms) }
const turn = (fetchImpl, extra = {}) => converseTurn({ message: 'a 20 EMA', state: newAuthoringState(), fetchImpl, sleep, ...extra })

const WHOLE = [': open\n\n', line({ event: 'stage', stage: 'writing' }), line({ event: 'stage', stage: 'testing' }),
  line({ event: 'program_ready', turn: 'js', script: SCRIPT }), ': keep-alive\n\n', line({ event: 'stage', stage: 'checking' }),
  line({ event: 'result', body: OK })]
const cut = (text, at) => [text.slice(0, at), text.slice(at)]

describe('a turn asked for as a stream', () => {
  it('hears every event before the answer, in order, and answers exactly as the plain turn does', async () => {
    const text = WHOLE.join('')
    const heard = []
    const { fetchImpl, sent } = scripted(sse([...cut(text, 37), '']))
    const streamed = await turn(fetchImpl, { onEvent: (e) => heard.push(e) })
    expect(sent.map((s) => s.url)).toEqual([CONVERSE_STREAM_ENDPOINT])
    expect(sent[0].init.headers.Accept).toBe('text/event-stream')
    expect(heard.map((e) => e.event === 'stage' ? e.stage : e.event)).toEqual(['writing', 'testing', 'program_ready', 'checking'])
    expect(heard[2].script).toEqual(SCRIPT)
    const plain = await turn(scripted(json(200, OK)).fetchImpl)
    expect(streamed).toEqual(plain)
    expect(streamed.ok).toBe(true)
  })

  it('reads an event cut anywhere across pieces of the stream', async () => {
    const text = WHOLE.join('')
    for (const at of [1, 9, 60, text.length - 3]) {
      const heard = []
      const end = await readTurnStream(sse(cut(text, at)), (e) => heard.push(e))
      expect(end).toEqual({ body: OK })
      expect(heard.length).toBe(4)
    }
  })

  it('a stream error is the refusal the plain door would have given with that status', async () => {
    const { fetchImpl } = scripted(sse([line({ event: 'program_ready', turn: 'js', script: SCRIPT }), line({ event: 'error', status: 500, detail: null })]))
    const r = await turn(fetchImpl, { onEvent: () => {} })
    expect(r.ok).toBe(false)
    expect(r.gate).toBe('http:500')
    const plain = await turn(scripted(json(500, {})).fetchImpl)
    expect(r).toEqual(plain)
  })

  it('a stream that ends before its answer is asked once more, after the listener is told to forget what it heard', async () => {
    slept.length = 0
    const heard = []
    const { fetchImpl, sent } = scripted(sse([line({ event: 'program_ready', turn: 'js', script: SCRIPT })]), sse(WHOLE))
    const r = await turn(fetchImpl, { onEvent: (e) => heard.push(e.event) })
    expect(r.ok).toBe(true)
    expect(sent.length).toBe(2)
    expect(slept).toEqual([RESEND_WAIT_MS])
    expect(heard.indexOf('reset')).toBe(1)                            // after the lost turn's program, before the new turn's
    expect(heard.filter((e) => e === 'program_ready').length).toBe(2)
  })

  it('two lost streams are a lost connection, never a third request', async () => {
    const { fetchImpl, sent } = scripted(sse([': open\n\n']), sse([': open\n\n']), sse(WHOLE))
    const r = await turn(fetchImpl, { onEvent: () => {} })
    expect(r.gate).toBe('network')
    expect(sent.length).toBe(2)
  })

  it('a server whose stream is switched off answers one JSON body, read as before', async () => {
    const heard = []
    const { fetchImpl, sent } = scripted(json(200, OK))
    const r = await turn(fetchImpl, { onEvent: (e) => heard.push(e) })
    expect(sent[0].url).toBe(CONVERSE_STREAM_ENDPOINT)
    expect(r.ok).toBe(true)
    expect(heard).toEqual([])
  })

  it('a server without the stream door (404) is asked the plain way, once', async () => {
    const { fetchImpl, sent } = scripted(json(404, { detail: 'Not Found' }), json(200, OK))
    const r = await turn(fetchImpl, { onEvent: () => {} })
    expect(sent.map((s) => s.url)).toEqual([CONVERSE_STREAM_ENDPOINT, CONVERSE_ENDPOINT])
    expect(r.ok).toBe(true)
  })

  it('a member who stops mid-stream gets the stopped turn, and the answer is never read', async () => {
    const ctl = new AbortController()
    let ctrl
    const body = new ReadableStream({ start(c) { ctrl = c; c.enqueue(enc.encode(line({ event: 'stage', stage: 'writing' }))) } })   // never closes
    const r0 = { status: 200, ok: true, body, headers: { get: () => 'text/event-stream' } }
    const fetchImpl = async (url, init) => {
      // as a browser does: the aborted request errors its body, so the pending read rejects
      init.signal.addEventListener('abort', () => ctrl.error(new DOMException('aborted', 'AbortError')))
      return r0
    }
    const heard = []
    const p = turn(fetchImpl, { signal: ctl.signal, onEvent: (e) => { heard.push(e); ctl.abort() } })
    const r = await p
    expect(r.gate).toBe(STOPPED_GATE)
    expect(heard.length).toBe(1)
  })
})

describe('CONTROLS: the plain turn is unchanged', () => {
  it('a caller that does not listen asks /converse, with no Accept header', async () => {
    const { fetchImpl, sent } = scripted(json(200, OK))
    await turn(fetchImpl)
    expect(sent[0].url).toBe(CONVERSE_ENDPOINT)
    expect(sent[0].init.headers).toEqual({ 'Content-Type': 'application/json' })
  })

  it('the build switch off: a listening caller asks /converse too', async () => {
    expect(turnStreamEnabled({})).toBe(true)
    expect(turnStreamEnabled({ VITE_DOOR_TURN_STREAM: '1' })).toBe(true)
    expect(turnStreamEnabled({ VITE_DOOR_TURN_STREAM: '0' })).toBe(false)
  })
})
