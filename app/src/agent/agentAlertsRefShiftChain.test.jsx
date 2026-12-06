// #4069 × REF-SHIFT (AUDIT pin 2): omitting a stale alert book renumbers refs, so the chain is pinned end to end.
// Turn 1 shows both alert books (refs); the model's reply NAMES an alert by its ref. Between turns an alert arrives on
// each book. Turn 2 is routed elsewhere: both books are omitted (the refs of later sections move). Turn 3 is about alerts:
// the books are back, re-read, and turn 1's ref now names the ARRIVED alert, not the one the reply meant.
// The browser half is pinned here (the shift is real; nothing in a request carries turn 1's ref outside the context);
// the server half replays the recorded turn-3 context with turn 1's reply as history through #4050's scrub:
// tests/test_uct_agent_alerts_ref_shift_chain.py (fixture tests/fixtures/agent_alerts_ref_shift_chain.json, kept current
// here; UPDATE_ALERTS_REF_SHIFT=1 rewrites it). Value-free: refs and fixture symbols only.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { pinClock } from './qa/capabilityRegression/testing/clock'
import { mountCase } from './qa/capabilityRegression/testing/harness'

pinClock()
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const FIXTURE = resolve(__dirname, '../../../tests/fixtures/agent_alerts_ref_shift_chain.json')
const AAPL = { id: 'al-aapl', sym: 'AAPL', target_price: 150, direction: 'above' }
const NVDA = { id: 'al-nvda', sym: 'NVDA', target_price: 90, direction: 'below' }
const RSI = { id: 101, sym: 'AAPL', indicator: 'rsi', condition: 'crosses_above', threshold: 70, tf: 'D' }
const ALERTS_TURN = 'tell me whether the alerts I have going make sense for this market'
const OTHER_TURN = 'what does relative strength mean for a stock'
const refOf = (body, key, sym) => (body.context[key] || []).find(a => a.symbol === sym)?.ref
const refsOnly = (ctx, keys) => Object.fromEntries(keys.filter(k => ctx[k]).map(k => [k, ctx[k].map(e => ({ ref: e.ref, ...(e.symbol ? { symbol: e.symbol } : {}) }))]))

describe('#4069 omission × ref shift: a ref from turn 1 text never acts on the alert that now holds it', () => {
  it('records the three turns on the real panel and keeps the server-replay fixture current', async () => {
    const m = mountCase('ONE_DEFAULT_IA', { seed: { alerts: [AAPL], indicatorAlerts: [RSI] } })
    let said = null
    m.p.st.envelopes.push((b) => {
      said = `Your AAPL price alert is ${refOf(b, 'alerts', 'AAPL')} and your AAPL RSI alert is ${refOf(b, 'indicatorAlerts', 'AAPL')}.`
      return m.p.env('answer', [], said)
    }, m.p.env('answer', [], 'ok'), m.p.env('answer', [], 'ok'))
    await m.say(ALERTS_TURN)
    m.st.alerts = [{ ...m.st.alerts[0], ...NVDA }, ...m.st.alerts]                     // arrive between the turns
    m.st.ialerts = [{ ...m.st.ialerts[0], id: 102, sym: 'NVDA' }, ...m.st.ialerts]
    await m.say(OTHER_TURN)
    await m.say(ALERTS_TURN)
    const [b1, b2, b3] = m.p.st.calls.filter(c => c[1] === '/api/agent/turn').map(c => c[2])
    const r1 = { alerts: refOf(b1, 'alerts', 'AAPL'), indicatorAlerts: refOf(b1, 'indicatorAlerts', 'AAPL') }
    // turn 2: both books omitted
    expect(b2.context.alerts).toBeUndefined()
    expect(b2.context.indicatorAlerts).toBeUndefined()
    // turn 3: back, re-read; turn 1's refs now name the ARRIVED alerts (the hazard the server scrub must stop)
    for (const k of ['alerts', 'indicatorAlerts']) {
      expect((b3.context[k] || []).find(a => a.ref === r1[k])?.symbol).toBe('NVDA')
      expect(refOf(b3, k, 'AAPL')).not.toBe(r1[k])
    }
    // the browser never carries turn 1's refs outside the context (pending, memory, anything else in the body)
    const outside = JSON.stringify({ ...b3, context: { ...b3.context, alerts: undefined, indicatorAlerts: undefined, alertLibrary: undefined, indicatorAlertLibrary: undefined, conversation_memory: undefined }, capabilities: undefined })
    for (const r of Object.values(r1)) expect(outside).not.toMatch(new RegExp(`"${r}"`))
    const doc = {
      about: 'agentAlertsRefShiftChain.test.jsx: turn 1 reply (names refs) + turn 3 context (refs + fixture symbols only)',
      turn1Reply: said,
      turn1Refs: r1,
      turn3Context: refsOnly(b3.context, ['alertLibrary', 'alerts', 'indicatorAlertLibrary', 'indicatorAlerts']),
    }
    const text = JSON.stringify(doc, null, 1) + '\n'
    if (process.env.UPDATE_ALERTS_REF_SHIFT === '1') writeFileSync(FIXTURE, text)
    expect(readFileSync(FIXTURE, 'utf8').replace(/\r\n/g, '\n')).toBe(text)
  }, 40000)
})
