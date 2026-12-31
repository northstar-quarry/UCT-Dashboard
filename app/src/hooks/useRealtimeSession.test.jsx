import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import useJ2SelectedAccount from '../pages/journal-2-0/hooks/useJ2SelectedAccount'
import useRealtimeSession from './useRealtimeSession'

// Ending a live talk while it still says "Connecting…" (2026-12-28): it came up all the same a moment later, with the microphone open.
const voice = vi.hoisted(() => Object.fromEntries(['beginRealtime', 'realtimeConnected', 'realtimeDisconnect', 'realtimeError', 'playStream'].map((name) => [name, vi.fn()])))
vi.mock('../context/VoiceContext', () => ({ useVoice: () => voice, getVoicePageHint: () => null }))
vi.mock('./useReadAloud', () => ({ default: () => ({ play: vi.fn() }) }))
vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }))
const mine = vi.hoisted(() => ({ accounts: [{ id: 'a' }, { id: 'b' }], isLoading: false, error: null }))
vi.mock('../pages/journal-2-0/hooks/useJ2Accounts', () => ({ default: () => mine }))

const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve() })
const answer = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => 'sdp' })
/** A step of connecting that waits until the test lets it go. */
function gate() {
  const waiting = []
  return { wait: () => new Promise((go, fail) => waiting.push({ go, fail })), waiting }
}
let token, microphone, exchange, tracks, connections, heard

beforeEach(() => {
  Object.values(voice).forEach((f) => f.mockClear())
  token = gate(); microphone = gate(); exchange = gate(); tracks = []; connections = []; heard = {}
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn((url) => (url.endsWith('/session_token') ? token.wait() : /openai/.test(url) ? exchange.wait() : Promise.resolve(answer({})))))
  vi.stubGlobal('navigator', { ...globalThis.navigator, mediaDevices: { getUserMedia: vi.fn(() => microphone.wait()) } })
  vi.stubGlobal('RTCPeerConnection', class {
    constructor() { connections.push(this) }
    addTrack() {}
    createDataChannel() { return { readyState: 'open', send() {}, addEventListener: (type, f) => { heard[type] = f }, close() {} } }
    async createOffer() { return { sdp: 'offer' } }
    async setLocalDescription() {}
    async setRemoteDescription() { if (this.closed) throw new Error('InvalidStateError') }
    close() { this.closed = true }
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const talk = () => renderHook(() => useRealtimeSession()).result.current
const press = async (f) => { act(() => { f() }); await settle() }
const giveToken = async (i = 0) => { token.waiting[i].go(answer({ session_id: `s${i}`, model: 'm', client_secret: 'x' })); await settle() }
const giveMicrophone = async (i = 0) => { const track = { stop: vi.fn() }; tracks.push(track); microphone.waiting[i].go({ getTracks: () => [track] }); await settle() }
const ends = () => fetch.mock.calls.filter(([url]) => url.endsWith('/session/end')).map(([, o]) => JSON.parse(o.body))
const endedSessions = () => ends().map((e) => e.session_id)
const connected = async (connect) => { await press(connect); await giveToken(); await giveMicrophone(); exchange.waiting[0].go(answer({})); await settle() }

describe('a live talk', () => {
  it('connects step by step, and End closes the microphone and the session', async () => {
    const { connect, disconnect } = talk()
    await press(connect); await giveToken(); await giveMicrophone()
    expect(connections).toHaveLength(1)
    exchange.waiting[0].go(answer({})); await settle()
    expect(tracks[0].stop).not.toHaveBeenCalled()
    await press(disconnect)
    expect(tracks[0].stop).toHaveBeenCalled()
    expect([connections[0].closed, endedSessions()]).toEqual([true, ['s0']])
  })

  it.each([['b', 'b'], ['_all_', '_all_'], [null, null]])('its end says which account was chosen in the Journal (%s): the note of it stands in that chat', async (chosen, said) => {
    if (chosen) localStorage.setItem('uct.j2.selectedAccountId', chosen)
    const { connect, disconnect } = talk()
    await connected(connect); await press(disconnect)
    expect(ends()).toEqual([{ session_id: 's0', duration_seconds: 0, account_id: said }])
  })

  it('"switch to my IRA": the Journal on screen follows, and so does the note of the talk', async () => {
    const page = renderHook(() => useJ2SelectedAccount())
    expect(page.result.current.accountId).toBe('a')
    const { connect, disconnect } = talk()
    await connected(connect)
    const elsewhere = fetch.getMockImplementation()
    fetch.mockImplementation((url) => (url.endsWith('/exec') ? Promise.resolve(answer({ ok: true, narration: 'Switched to IRA.', client_action: { type: 'switch_account', account_id: 'b' } })) : elsewhere(url)))
    act(() => { heard.message({ data: JSON.stringify({ type: 'response.function_call_arguments.done', call_id: 'c1', name: 'switch_account', arguments: '{"account_name":"IRA"}' }) }) })
    await settle()
    expect(page.result.current.accountId).toBe('b')
    await press(disconnect)
    expect(ends()[0].account_id).toBe('b')
  })

  it('ended while the server was asked: the microphone is never opened, and the session the server made is closed', async () => {
    const { connect, disconnect } = talk()
    await press(connect); await press(disconnect); await giveToken()
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled()
    expect([connections, endedSessions()]).toEqual([[], ['s0']])
    expect(voice.realtimeError).not.toHaveBeenCalled()
  })

  it('"Not now" to the AI question ends it quietly: no failure, nothing to try again', async () => {
    const { connect } = talk()
    const refused = (code) => new Response(JSON.stringify({ detail: { code } }), { status: 428, headers: { 'Content-Type': 'application/json' } })
    await press(connect); token.waiting[0].go(refused('ai_consent_required')); await settle(); await settle()
    expect([voice.realtimeDisconnect.mock.calls.length, voice.realtimeError.mock.calls.length]).toEqual([1, 0])
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled()
    // Any other 428 is a failure like the rest.
    await press(connect); token.waiting[1].go(refused('something_else')); await settle(); await settle()
    expect(voice.realtimeError).toHaveBeenCalledWith("Couldn't start voice (error 428). Try again.")
  })

  it('ended while the browser asked for the microphone: it is closed again as soon as it is allowed', async () => {
    const { connect, disconnect } = talk()
    await press(connect); await giveToken(); await press(disconnect); await giveMicrophone()
    expect(tracks[0].stop).toHaveBeenCalled()
    expect([connections, endedSessions()]).toEqual([[], ['s0']])
  })

  it('ended in the last step: no message about a connection that was lost', async () => {
    const { connect, disconnect } = talk()
    await press(connect); await giveToken(); await giveMicrophone(); await press(disconnect)
    exchange.waiting[0].go(answer({})); await settle()
    expect(tracks[0].stop).toHaveBeenCalled()
    expect(voice.realtimeError).not.toHaveBeenCalled()
  })

  it('ended and started again at once: only the second one lives', async () => {
    const { connect, disconnect } = talk()
    await press(connect); await press(disconnect); await press(connect)
    await giveToken(1); await giveToken(0); await giveMicrophone()
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1)
    expect([connections.length, endedSessions(), tracks[0].stop.mock.calls.length]).toEqual([1, ['s0'], 0])
    await press(disconnect)
    expect(endedSessions()).toEqual(['s0', 's1'])
  })
})
