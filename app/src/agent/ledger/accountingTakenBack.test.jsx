// M1 PR3 — a whole reading taken back (runCompound fallBack, routing v2; the G1/G2 F2 shape): the step that ran and was
// taken back is said as taken back, never as done; the request then goes on to the model as one whole step.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import process from 'node:process'
import { cleanup, screen } from '@testing-library/react'
import { registerBuiltins } from '../builtins'
import { setupPanel, bareSettings } from '../testing/panelHarness'
import { ledgerCensus, _resetLedger } from './ledger.js'
import { _clearAccountingSide } from './accountingRun.js'
import { _setLedgerTestMode } from './flag.js'
import { _resetAgentConfig, loadAgentConfig } from '../agentClient'
import { routingV2Active } from '../nlm1/flag'

vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
// S9: `on` is unreachable in the product (PR1's flag accepts off | shadow); lifted here through the flag's test seam only
vi.mock('./flag', async (orig) => {
  const m = await orig()
  let forced = null
  return { ...m, ledgerMode: () => forced ?? m.ledgerMode(), _setLedgerTestMode: (x) => { forced = x } }
})
registerBuiltins()

let p
// ONE fixed local day for every render compared (the CI flake of 2026-12-05: a run that crossed midnight UTC stamped one
// transcript "Yesterday at", the other not). Only Date is faked and it still advances, so the harness's real timers run;
// the day label stays IN the comparison — it is the same day for both renders, never stripped.
const NOON = new Date(2026, 5, 15, 12, 0, 0, 0)
const pinClock = () => { vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(NOON) }
async function routingV2() {
  const inner = globalThis.fetch
  globalThis.fetch = vi.fn(async (url, init = {}) => (url === '/api/agent/config'
    ? new Response(JSON.stringify({ conversations: [], routing_v2: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    : inner(url, init)))
  try { localStorage.setItem('uct.agent.routingV2', '1') } catch { /* */ }
  _resetAgentConfig()
  await loadAgentConfig()
  expect(routingV2Active()).toBe(true)
}
beforeEach(async () => { pinClock(); p = setupPanel(); _resetLedger(); _clearAccountingSide(); await routingV2() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })
const blocks = () => screen.queryAllByTestId('agent-accounting').map(n => [...n.querySelectorAll('[data-testid="agent-accounting-summary"], li')].map(x => x.textContent))
const mount = (syms) => {
  const widgets = syms.map((_, i) => ({ id: `w${i}`, x: i * 12, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } }))
  return p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, syms[i]])))
}
const F2 = 'Change SPY to the 1-hour timeframe and then change it to QQQZ'

const plain = (t) => String(t).replace(/\d{1,2}:\d{2}\s?[AP]M/g, '')
const stored = (b) => JSON.stringify(b.state.widgets.map(w => [w.id, w.opts?.tf || 'D', w.opts?.symbol || null]))
async function run(mode) {
  _setLedgerTestMode(mode === 'off' ? null : mode)
  const m = mount(['SPY', 'NVDA'])
  const before = stored(m.board)
  await m.say(F2)
  return { blocks: blocks(), transcript: plain(p.transcript()), board: stored(m.board), before, rows: ledgerCensus().rows }
}

describe.skipIf(!!process.env.UCT_TEST_LEDGER)('taken back (G1/G2 F2 shape, routing v2) (skipped under the shadow census: these tests set the ledger mode themselves, which the census forces to shadow by design)', () => {
  it('on: the step that ran and was taken back is said as taken back (never done); the board is as it was', async () => {
    const on = await run('on')
    expect(on.board).toBe(on.before)
    expect(on.blocks).toEqual([[
      '1 of 3 steps done, 2 not done.',
      'Taken back: “Change SPY to the 1-hour timeframe” — the request did not go through as a whole, so I undid it.',
      'Not done: “change it to QQQZ” — it didn’t go through (see above).',
      'Answered: “Change SPY to the 1-hour timeframe and then change it to QQQZ”.',
    ]])
    const steps = on.rows.at(-1).steps
    expect(steps.map(s => [s.spanSource, s.outcome?.outcome, s.outcome?.cause])).toEqual([['rewrite', 'refused', 'taken-back'], ['rewrite', 'refused', 'rail'], ['whole', 'done', 'answered']])
    expect(on.blocks.flat().join(' ')).not.toMatch(/Done: “Change SPY to the 1-hour/)
  }, 60000)
  it('off and shadow: no block, the same transcript', async () => {
    const off = await run('off')
    cleanup(); pinClock(); p = setupPanel(); _resetLedger(); _clearAccountingSide(); await routingV2()
    const sh = await run('shadow')
    expect(off.blocks).toEqual([])
    expect(sh.blocks).toEqual([])
    expect(sh.transcript).toBe(off.transcript)
    expect(off.board).toBe(off.before)
  }, 90000)
})
