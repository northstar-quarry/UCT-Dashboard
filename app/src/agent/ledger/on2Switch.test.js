// M1 ON-2 — the switch, browser side (C:/w/M1-ON-CUTOVER-PLAN-2026-11-30.md §3). The effective mode is min(browser key,
// server config), read per request; a v1 turn body carries `ledger: 'on'` ONLY when that mode is `on`, never otherwise.
//   R-ON-1 (browser half): a member's config has no `ledger` → the key `on` is off, and no turn body carries `ledger`
//          (not even one the caller put there).
//   R-ON-3 (browser half): off and shadow, a turn body goes out exactly as master sends it (no `ledger` key; the same object).
//   R-ON-4 browser cap: the key `on` with the server saying `shadow` → effective shadow, and no TurnIn.ledger is sent.
//   R-ON-6 (browser half): per request — the key or the config changing shows at the very next turn, nothing cached.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ledgerMode, LEDGER_KEY, _setLedgerTestMode } from './flag'
import * as client from '../agentClient'

const sent = []
let config = {}
function fakeFetch() {
  return vi.fn(async (url, init) => {
    if (url === '/api/agent/config') return new Response(JSON.stringify(config), { status: 200 })
    sent.push({ url, body: init?.body ? JSON.parse(init.body) : null })
    return new Response(JSON.stringify({ conversationId: 'c', envelope: { disposition: 'answer', reply: 'ok', ops: [] } }), { status: 200 })
  })
}
async function arm(serverSays, key, planner = null) {
  client._resetAgentConfig()
  config = { ...(serverSays == null ? {} : { ledger: serverSays }), ...(planner ? { planner } : {}) }
  globalThis.fetch = fakeFetch()
  await client.loadAgentConfig()
  if (key == null) localStorage.removeItem(LEDGER_KEY); else localStorage.setItem(LEDGER_KEY, key)
}
const BODY = () => ({ message: 'switch NVDA to weekly', conversationId: null, context: { surface: 'charts' }, capabilities: [] })
async function turnBody(body = BODY()) {
  sent.length = 0
  await client.agentTurn(body)
  expect(sent).toHaveLength(1)
  return sent[0].body
}

let realFetch
beforeEach(() => { realFetch = globalThis.fetch; _setLedgerTestMode(null); client._resetAgentConfig(); try { localStorage.clear() } catch { /* */ } })
afterEach(() => { globalThis.fetch = realFetch; _setLedgerTestMode(null); client._resetAgentConfig(); try { localStorage.clear() } catch { /* */ } })

describe('ON-2: the turn body carries ledger:on only under an effective on', () => {
  it('the armed admin (server on, key on): ledger:on goes out on /api/agent/turn', async () => {
    await arm('on', 'on')
    expect(ledgerMode()).toBe('on')
    const b = await turnBody()
    expect(b.ledger).toBe('on')
    expect(sent[0].url).toBe('/api/agent/turn')
    const { ledger, ...rest } = b                                         // eslint-disable-line no-unused-vars
    expect(rest).toEqual(client.modelSafeBody(BODY()))                    // nothing else changes
  })

  it('the streamed turn carries it too (the same TurnIn on /api/agent/turn/stream)', async () => {
    await arm('on', 'on')
    sent.length = 0
    await client.agentTurnStream(BODY())
    expect(sent).toHaveLength(1)
    expect(sent[0].url).toBe('/api/agent/turn/stream')
    expect(sent[0].body.ledger).toBe('on')
  })

  it('R-ON-1 (browser): a member — the server never says ledger — is off, and no ledger is sent even if the caller asks', async () => {
    await arm(null, 'on')
    expect(ledgerMode()).toBe('off')
    expect('ledger' in await turnBody()).toBe(false)
    expect('ledger' in await turnBody({ ...BODY(), ledger: 'on' })).toBe(false)
    sent.length = 0
    await client.agentTurnStream({ ...BODY(), ledger: 'on' })
    expect('ledger' in sent[0].body).toBe(false)
  })

  it('R-ON-4 browser cap: the key on with the server saying shadow is shadow, and no TurnIn.ledger is sent', async () => {
    await arm('shadow', 'on')
    expect(ledgerMode()).toBe('shadow')
    expect('ledger' in await turnBody()).toBe(false)
    expect('ledger' in await turnBody({ ...BODY(), ledger: 'on' })).toBe(false)
    await arm('on', 'shadow')                                             // and the other way round: the key caps the server
    expect(ledgerMode()).toBe('shadow')
    expect('ledger' in await turnBody()).toBe(false)
  })

  it('R-ON-3 (browser): off and shadow, the body is master\'s — no ledger key, and the very same object', async () => {
    for (const [server, key] of [[null, null], ['on', null], ['shadow', 'shadow'], [null, 'shadow'], ['shadow', null]]) {
      await arm(server, key)
      expect(ledgerMode()).not.toBe('on')
      const body = BODY()
      expect(client.withTurnLedger(body)).toBe(body)
      expect(await turnBody(body)).toEqual(client.modelSafeBody(BODY()))
      expect(JSON.stringify(sent[0].body)).toBe(JSON.stringify(client.modelSafeBody(BODY())))
    }
  })

  it('R-ON-6 (browser): read per request — the key or the config changing shows at the next turn', async () => {
    await arm('on', 'on')
    expect((await turnBody()).ledger).toBe('on')
    localStorage.setItem(LEDGER_KEY, 'shadow')                            // rollback lever 1: the admin's own key
    expect('ledger' in await turnBody()).toBe(false)
    localStorage.setItem(LEDGER_KEY, 'on')
    expect((await turnBody()).ledger).toBe('on')
    await arm('shadow', 'on')                                             // the server lowered it
    expect('ledger' in await turnBody()).toBe(false)
    await arm('on', 'on'); localStorage.removeItem(LEDGER_KEY)
    expect('ledger' in await turnBody()).toBe(false)
  })

  it('planner v2 (agentTurnV2 / agentResumeV2) NEVER carries ledger, even with the effective mode on', async () => {
    await arm('on', 'on')
    expect(ledgerMode()).toBe('on')
    sent.length = 0
    await client.agentTurnV2(BODY())
    await client.agentResumeV2({ turnId: 't', id: 's1', status: 'done', receipt: null, refusal: null })
    expect(sent.map(s => s.url)).toEqual(['/api/agent/turn/stream', '/api/agent/turn/resume'])
    for (const s of sent) expect('ledger' in s.body).toBe(false)
    expect(JSON.stringify(sent[0].body)).toBe(JSON.stringify(client.modelSafeBody(BODY())))     // v2's body is master's
  })

  it('a config that failed is off, and so is a failing mode read (and a non-body request is recorded)', async () => {
    client._resetAgentConfig()
    globalThis.fetch = vi.fn(async (url, init) => {
      if (url === '/api/agent/config') throw new Error('down')
      sent.push({ url, body: JSON.parse(init.body) })
      return new Response(JSON.stringify({ envelope: { disposition: 'answer', reply: 'ok', ops: [] } }), { status: 200 })
    })
    await client.loadAgentConfig()
    localStorage.setItem(LEDGER_KEY, 'on')
    expect(ledgerMode()).toBe('off')
    expect('ledger' in await turnBody({ ...BODY(), ledger: 'on' })).toBe(false)
  })
})

// ── AUDIT-2 F1: EVERY turn sender in agentClient.js, enumerated from the module itself (a new sender is caught) ─────────
// Each exported function is called with a body that ALREADY carries ledger:'on'; every request it makes to /api/agent/turn*
// is recorded. Effective off: no request carries `ledger`. Effective on: only the two v1 senders carry it ('on', the switch);
// planner v2's turn / resume / step result never do.
const TURN_SENDERS = ['agentResumeV2', 'agentStepResult', 'agentTurn', 'agentTurnStream', 'agentTurnV2']
const V1_SENDERS = ['agentTurn', 'agentTurnStream']
async function sweep() {
  const byName = {}
  for (const name of Object.keys(client).sort()) {
    const fn = client[name]
    if (typeof fn !== 'function' || name.startsWith('_') || name === 'loadAgentConfig') continue
    sent.length = 0
    try {
      await Promise.race([Promise.resolve().then(() => fn({ ...BODY(), ledger: 'on' }, () => {})), new Promise(r => setTimeout(r, 300))])
    } catch { /* a non-sender refusing the argument is fine */ }
    const turnReqs = sent.filter(s => String(s.url).startsWith('/api/agent/turn'))
    if (turnReqs.length) byName[name] = turnReqs.map(s => s.body)
  }
  return byName
}
describe('AUDIT-2 F1: no turn sender lets a caller-set ledger reach the wire', () => {
  it('effective OFF: every sender, every request, no ledger key', async () => {
    await arm(null, null)
    expect(ledgerMode()).toBe('off')
    const by = await sweep()
    expect(Object.keys(by).sort()).toEqual(TURN_SENDERS)
    for (const [name, bodies] of Object.entries(by)) for (const b of bodies) expect([name, 'ledger' in b]).toEqual([name, false])
  })
  it('effective ON (planner v1): only the v1 senders carry ledger:on; v2 turn / resume / step never carry it', async () => {
    await arm('on', 'on')
    expect(ledgerMode()).toBe('on')
    const by = await sweep()
    expect(Object.keys(by).sort()).toEqual(TURN_SENDERS)
    for (const [name, bodies] of Object.entries(by)) {
      for (const b of bodies) {
        if (V1_SENDERS.includes(name)) expect([name, b.ledger]).toEqual([name, 'on'])
        else expect([name, 'ledger' in b]).toEqual([name, false])
      }
    }
  })
})

// ── AUDIT-2 F2: a planner-v2 server caps the effective mode at shadow (a CODE cap in flag.js, not an arming rule) ───────
describe('AUDIT-2 F2: planner v2 → at most shadow', () => {
  it('server ledger:on + planner v2 + key on is shadow: nothing enforces, no ledger on any turn body', async () => {
    await arm('on', 'on', 'v2')
    expect(client.serverPlanner()).toBe('v2')
    expect(ledgerMode()).toBe('shadow')
    expect('ledger' in await turnBody()).toBe(false)
    const by = await sweep()
    for (const [name, bodies] of Object.entries(by)) for (const b of bodies) expect([name, 'ledger' in b]).toEqual([name, false])
  })
  it('the cap only ever lowers: v2 with shadow stays shadow, v2 with nothing stays off; v1 is on again at the next read', async () => {
    await arm('shadow', 'on', 'v2'); expect(ledgerMode()).toBe('shadow')
    await arm(null, 'on', 'v2'); expect(ledgerMode()).toBe('off')
    await arm('on', 'shadow', 'v2'); expect(ledgerMode()).toBe('shadow')
    await arm('on', 'on', 'v1'); expect(ledgerMode()).toBe('on')
  })
})
