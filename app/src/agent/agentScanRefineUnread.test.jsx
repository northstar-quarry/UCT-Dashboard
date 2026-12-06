// Backlog item 4 (from the still-open #1033, ported to current master): a refinement of the LAST SCREEN when UCT could not
// give it back.
//   (a) the stored last screen can't be READ (HTTP 5xx): the reply says the screen couldn't be read and offers a retry —
//       never "Which screen should I narrow? Run one first." (that is for a chat that has no screen); the retry reads again.
//   (b) the newest screen's SAVE failed, the member switches chats and comes back: the refinement composes onto the
//       CURRENT screen (the one held in this session), never silently onto the OLDER copy the server still holds; the
//       held copy is saved again.
// The REAL panel (panelHarness: AgentPanel + useAgent) with the scripted planner; the screener's own route. The chat
// switch in (b) is the active conversation changing (noteConversation, what useAgent does on a switch) with the other
// chat's screen restored there (ensureLast) — the History UI itself is not driven.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { waitFor } from '@testing-library/react'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import { setupPanel, ONE } from './testing/panelHarness'
import { registerBuiltins } from './builtins'
import { _resetScreenerCache, ensureLast } from './capabilities/screener'
import { _resetAgentConfig, noteConversation } from './agentClient'
import { RESAVED_NOTE, NEWER_ELSEWHERE_NOTE, UNCHECKED_NOTE, persistLastScreen, restoreLastScreen } from './capabilities/scanRefine'
import { _resetTurns } from './trace'

registerBuiltins()

const META = { fields: [
  { key: 'price', label: 'Price', type: 'range', unit: '$' },
  { key: 'chg_pct_3m', label: '3M %', type: 'range', unit: '%' },
] }
let p, state, getFails, putFails, seen
beforeEach(() => {
  _resetScreenerCache(); _resetAgentConfig(); _resetTurns()
  state = {}; getFails = 0; putFails = 0; seen = []
  p = setupPanel()
  const harness = globalThis.fetch
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url)
    const method = init.method || 'GET'
    const body = init.body ? JSON.parse(init.body) : null
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
    if (u === '/api/agent/config') return json({ stream: false, nl1: false, data: false, scan: false, data_kinds: [] })
    if (u.startsWith('/api/screener/fields')) return json(u.includes('options') ? { options: {} } : META)
    if (u === '/api/screener/saved-screens') return json({ saved: [], starters: [] })
    if (u === '/api/screener/scan') { seen.push(['scan', body]); return json({ total: 2, rows: [{ ticker: 'AAA', price: 60, chg_pct_3m: 9 }, { ticker: 'BBB', price: 55, chg_pct_3m: 7 }], snapshot_date: '2026-10-30' }) }
    const m = /^\/api\/agent\/conversations\/([^/]+)\/state\/lastScreen$/.exec(u)
    if (m) {
      seen.push([method, m[1], body?.value ?? null, putFails > 0 && method === 'PUT' ? 'failed' : 'ok'])
      if (method === 'PUT') {
        if (putFails > 0) { putFails -= 1; return json({ detail: 'down' }, 503) }
        state[m[1]] = body.value; return json({ key: 'lastScreen', value: body.value })
      }
      if (getFails > 0) { getFails -= 1; return json({ detail: 'down' }, 503) }
      return json({ key: 'lastScreen', value: state[m[1]] || null, updated_at: state[m[1]] ? 1 : null })
    }
    return harness(url, init)
  })
})
afterEach(() => { noteConversation(null); _resetTurns(); vi.restoreAllMocks() })

const F = (field, op, value) => ({ field, op, value, max: null, values: null })
const screenOp = (b, args) => ({ action: 'screener.run', target: b.context.screener[0].ref,
  args: { filters: [], sort_field: null, sort_dir: null, mode: 'new', show: null, as: null, within: null, ...args } })
const plan = (args) => p.st.envelopes.push(b => p.env('apply', [screenOp(b, args)]))
const scans = () => seen.filter(s => s[0] === 'scan').map(s => s[1].filters)
const flush = () => new Promise(r => setTimeout(r, 0))
const putsTo = (id) => seen.filter(s => s[0] === 'PUT' && s[1] === id)
// what THIS message added to the transcript (the panel keeps earlier answers)
const newText = async (say, text) => { const n = p.transcript().length; await say(text); return p.transcript().slice(n) }
const ready = () => waitFor(() => expect(globalThis.fetch.mock.calls.some(c => c[0] === '/api/screener/saved-screens')).toBe(true))
const P10 = { key: 'price', op: 'gte', min: 10 }
const P50 = { key: 'price', op: 'gte', min: 50 }
const UP5 = { key: 'chg_pct_3m', op: 'gte', min: 5 }

describe('the last screen could not be READ: say so and offer a retry (never "Run one first")', () => {
  it('a 5xx on the read: the reply says the screen couldn\'t be read and offers a retry; nothing is scanned; the retry narrows the stored screen', async () => {
    const { say } = p.mount(...ONE())
    await ready()
    plan({ filters: [F('price', 'gte', 10)] })
    await say('stocks above $10')
    await flush()
    expect(state.ac_1?.spec?.filters).toEqual([P10])              // saved for this chat
    _resetScreenerCache()                                           // a reload: nothing in memory
    getFails = 99                                                   // UCT's state read is down for this message
    plan({ mode: 'refine', filters: [F('chg_pct_3m', 'gte', 5)] })
    const out = await newText(say, 'only the ones up 5% over three months')
    expect(out).toMatch(/couldn.t read this chat.s last screen/i)
    expect(out).toMatch(/try again/i)
    expect(out).not.toMatch(/Which screen should I narrow|Run one first/)
    expect(scans()).toHaveLength(1)                                  // nothing scanned on a guess
    // the retry reads again (the failure is not remembered as "no screen")
    getFails = 0
    plan({ mode: 'refine', filters: [F('chg_pct_3m', 'gte', 5)] })
    await say('try again')
    expect(scans()).toHaveLength(2)
    expect(scans()[1]).toEqual([P10, UP5])
  }, 30000)

  it('control: a chat that HAS no stored screen still asks for one (the read succeeded, nothing there)', async () => {
    const { say } = p.mount(...ONE())
    await ready()
    noteConversation('ac_7')
    plan({ mode: 'refine', filters: [F('chg_pct_3m', 'gte', 5)] })
    const out = await newText(say, 'only the ones up 5% over three months')
    expect(out).toMatch(/Which screen should I narrow\?/)
    expect(scans()).toHaveLength(0)
  }, 30000)
})

describe('the newest screen\'s SAVE failed, then a chat switch and back: refine the CURRENT screen, never the older copy', () => {
  it('the refinement composes onto the newest screen (held in this session), and that screen is saved again', async () => {
    const { say } = p.mount(...ONE())
    await ready()
    plan({ filters: [F('price', 'gte', 10)] })
    await say('stocks above $10')
    await flush()
    expect(state.ac_1.spec.filters).toEqual([P10])                // the server's copy: the FIRST screen
    putFails = 1
    plan({ filters: [F('price', 'gte', 50)] })
    await say('actually, stocks above $50')
    await flush()
    expect(state.ac_1.spec.filters).toEqual([P10])                // the newest save failed: the server still holds the older one
    // a chat switch: another chat's screen becomes the session's, then back
    state.ac_2 = { spec: { filters: [{ key: 'price', op: 'gte', min: 5 }], post: [], sort: null }, symbols: ['ZZZ'], total: 1, asOf: '2026-10-30', name: null, savedId: null }
    noteConversation('ac_2')
    expect((await ensureLast())?.spec?.filters).toEqual([{ key: 'price', op: 'gte', min: 5 }])
    noteConversation('ac_1')
    plan({ mode: 'refine', filters: [F('chg_pct_3m', 'gte', 5)] })
    const out = await newText(say, 'only the ones up 5% over three months')
    expect(scans().at(-1)).toEqual([P50, UP5])                     // the CURRENT screen, not [P10, UP5]
    // AUDIT-1 (3) [pin: resave-said]: the reply says the save was re-sent
    expect(out).toContain(RESAVED_NOTE)
    // AUDIT-1 (1) [pin: resave-same-save]: the re-sent save is EXACTLY the failed one (same chat, key, stored value / name)
    const ac1 = putsTo('ac_1')
    const failed = ac1.find(x => x[3] === 'failed')
    expect(failed[2].spec.filters).toEqual([P50])
    expect(ac1[ac1.indexOf(failed) + 1][2]).toEqual(failed[2])
    await flush()
    expect(state.ac_1.spec.filters).toEqual([P50, UP5])           // the refined screen is saved (and with it the held one)
  }, 30000)

  it('coming back to the chat, the held newest screen is saved again (the server stops holding the older copy)', async () => {
    const { say } = p.mount(...ONE())
    await ready()
    plan({ filters: [F('price', 'gte', 10)] })
    await say('stocks above $10')
    await flush()
    putFails = 1
    plan({ filters: [F('price', 'gte', 50)] })
    await say('actually, stocks above $50')
    await flush()
    expect(state.ac_1.spec.filters).toEqual([P10])
    noteConversation('ac_2')
    await ensureLast()
    noteConversation('ac_1')
    expect((await ensureLast())?.spec?.filters).toEqual([P50])     // the current screen, read from this session
    await flush()
    expect(state.ac_1.spec.filters).toEqual([P50])                 // and its save was tried again (no refinement needed)
  }, 30000)

  it('AUDIT-1 (2) [pin: resave-never-over-newer]: a newer copy saved ELSEWHERE after the failed save wins: never overwritten, narrowed instead, and said', async () => {
    const { say } = p.mount(...ONE())
    await ready()
    plan({ filters: [F('price', 'gte', 10)] })
    await say('stocks above $10')
    await flush()
    putFails = 1
    plan({ filters: [F('price', 'gte', 50)] })
    await say('actually, stocks above $50')
    await flush()
    // another tab / device saves a NEWER screen for this chat
    const P20 = { key: 'price', op: 'gte', min: 20 }
    state.ac_1 = { spec: { filters: [P20], post: [], sort: null }, symbols: ['CCC'], total: 1, asOf: '2026-10-30', name: null, savedId: null }
    noteConversation('ac_2'); await ensureLast(); noteConversation('ac_1')
    const before = putsTo('ac_1').length
    plan({ mode: 'refine', filters: [F('chg_pct_3m', 'gte', 5)] })
    const out = await newText(say, 'only the ones up 5% over three months')
    expect(scans().at(-1)).toEqual([P20, UP5])                     // the newer copy, not the session's [P50]
    expect(out).toContain(NEWER_ELSEWHERE_NOTE)
    await flush()
    // nothing re-sent the session's [P50] over it; the only write is the refined screen the member just ran
    expect(putsTo('ac_1').slice(before).map(x => x[2].spec.filters)).toEqual([[P20, UP5]])
  }, 30000)

  it('AUDIT-1 (2) [pin: resave-unchecked-no-write]: when UCT’s copy can’t be read, nothing is re-sent; the session’s screen is narrowed and that is said', async () => {
    const { say } = p.mount(...ONE())
    await ready()
    plan({ filters: [F('price', 'gte', 10)] })
    await say('stocks above $10')
    await flush()
    putFails = 1
    plan({ filters: [F('price', 'gte', 50)] })
    await say('actually, stocks above $50')
    await flush()
    noteConversation('ac_2'); await ensureLast(); noteConversation('ac_1')
    getFails = 99
    const before = putsTo('ac_1').length
    plan({ mode: 'refine', filters: [F('chg_pct_3m', 'gte', 5)] })
    const out = await newText(say, 'only the ones up 5% over three months')
    expect(scans().at(-1)).toEqual([P50, UP5])
    expect(out).toContain(UNCHECKED_NOTE)
    await flush()
    expect(putsTo('ac_1').slice(before).map(x => x[2].spec.filters)).toEqual([[P50, UP5]])   // only the member's new screen
  }, 30000)
})

// AUDIT-1 guard pins (#4051 review): the re-sent-save rules of scanRefine.js, driven through persistLastScreen /
// restoreLastScreen on the same server stand-in. Each pin is proven by its guard's mutant alone.
describe('the re-sent save: when it is sent, and when it never is', () => {
  const L = (filters) => ({ spec: { filters, post: [], sort: null }, symbols: ['AAA'], total: 1, asOf: '2026-10-30', name: null, savedId: null })
  const P20 = { key: 'price', op: 'gte', min: 20 }
  const stored = (id) => state[id]?.spec?.filters ?? null

  it('[pin: U2] the server holds NOTHING for the chat: the held failed save IS re-sent (and refined)', async () => {
    noteConversation('ac_9')
    putFails = 1
    expect((await persistLastScreen(L([P50])))?.ok).toBe(false)     // the chat's first save fails: nothing on the server
    expect(stored('ac_9')).toBeNull()
    const r = await restoreLastScreen()
    expect(r?.spec?.filters).toEqual([P50])                        // the held screen, never "no screen"
    expect(putsTo('ac_9').map(x => [x[2].spec.filters, x[3]])).toEqual([[[P50], 'failed'], [[P50], 'ok']])
    expect(stored('ac_9')).toEqual([P50])
  }, 30000)

  it('[pin: U5] save A, then save B fails, then the success of A lands LATE: B is still the held screen (re-sent and refined), never A', async () => {
    noteConversation('ac_5')
    const base = globalThis.fetch
    let release
    const gate = new Promise(r => { release = r })
    let held = true
    globalThis.fetch = vi.fn(async (u, i = {}) => {
      const res = await base(u, i)                                   // A reaches the server; only its reply is late
      if (held && (i.method || 'GET') === 'PUT') { held = false; await gate }
      return res
    })
    const a = persistLastScreen(L([P10]))                            // save A: stored, its success not seen yet
    await flush()
    putFails = 1
    expect((await persistLastScreen(L([P50])))?.ok).toBe(false)     // save B (newer) fails
    release()
    expect((await a)?.ok).toBe(true)                                // A's success lands after B's failure
    expect(stored('ac_5')).toEqual([P10])
    const r = await restoreLastScreen()
    expect(r?.spec?.filters).toEqual([P50])                         // B, not A silently
    expect(putsTo('ac_5').at(-1)[2].spec.filters).toEqual([P50])
    expect(stored('ac_5')).toEqual([P50])
  }, 30000)

  it('[pin: U7] after a NEWER copy saved elsewhere won, a second restore NEVER writes the old screen over it', async () => {
    noteConversation('ac_7')
    expect((await persistLastScreen(L([P10])))?.ok).toBe(true)
    putFails = 1
    expect((await persistLastScreen(L([P50])))?.ok).toBe(false)     // held
    state.ac_7 = L([P20])                                           // another tab saves a newer screen
    const before = putsTo('ac_7').length
    expect((await restoreLastScreen())?.spec?.filters).toEqual([P20])   // the newer copy wins (NEWER_ELSEWHERE)
    expect((await restoreLastScreen())?.spec?.filters).toEqual([P20])   // and again: the old screen is gone for good
    expect(putsTo('ac_7').length).toBe(before)                      // no write at all
    expect(stored('ac_7')).toEqual([P20])
  }, 30000)

  it('[pin: U9] a screen READ from the server, then a failed save: the next restore re-sends it (the server copy is unchanged)', async () => {
    state.ac_3 = L([P10])                                           // saved earlier (another session)
    noteConversation('ac_3')
    expect((await restoreLastScreen())?.spec?.filters).toEqual([P10])   // read: this session has now seen the server's copy
    putFails = 1
    expect((await persistLastScreen(L([P50])))?.ok).toBe(false)
    const r = await restoreLastScreen()
    expect(r?.spec?.filters).toEqual([P50])                         // the held screen, re-sent over the copy it last saw
    expect(putsTo('ac_3').map(x => [x[2].spec.filters, x[3]])).toEqual([[[P50], 'failed'], [[P50], 'ok']])
    expect(stored('ac_3')).toEqual([P50])
  }, 30000)
})
