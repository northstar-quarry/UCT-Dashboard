// M1 PR3 — the accounting block through the REAL panel (AgentPanel + useAgent + registry, routing, planner, policy, runtime,
// receipts), flag off / shadow / on. Stand-in: the Agent model (/api/agent/turn), scripted per test. No paid model call.
// Criterion D: every requested step ends done / asked / refused / unsupported and the reply says which; 0 silent drops on
// the exclusion, dependency, compound-stop, unsaved, not-done and dropped-clause classes. Shadow: transcripts equal off.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import process from 'node:process'
import { cleanup, screen } from '@testing-library/react'
import { registerBuiltins } from '../builtins'
import { setupPanel, ONE, bareSettings } from '../testing/panelHarness'
import { ledgerCensus, _resetLedger } from './ledger.js'
import { _clearAccountingSide } from './accountingRun.js'
import { _setLedgerTestMode } from './flag.js'
const ledgerRows = () => ledgerCensus().rows
const clearLedgerRows = () => { _resetLedger(); _clearAccountingSide() }

vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
// S9: PR1's flag accepts only off | shadow, so `on` (PR3's enforce mode) is unreachable in the product until AUDIT signs
// part (c)'s enforcement. This test reaches it through the flag's own test seam with the cap lifted, in this file only.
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
beforeEach(() => { pinClock(); p = setupPanel(); clearLedgerRows() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })
const setMode = (m) => _setLedgerTestMode(m === 'off' ? null : m)
const blocks = () => screen.queryAllByTestId('agent-accounting').map(n => n.textContent)
const ema = (n) => ({ defId: 'movingAverage', inputs: [{ key: 'period', value: n }, { key: 'maType', value: 'ema' }] })
const TOP = () => [[{ id: 'c', type: 'chart', x: 0, y: 0, w: 24, h: 10, color: 'N', opts: { settings: bareSettings() } }], { 'N:c': 'SPY' }]
// the transcript with its clock times taken out (two runs differ only by the minute)
const plain = (t) => String(t).replace(/\d{1,2}:\d{2}\s?[AP]M/g, '')
const DROP = 'make the qqq chart weekly, then add rsi, and tell me what you think of the setup'
const recordKinds = () => p.st.calls.filter(c => c[1] === '/api/agent/record').map(c => c[2]?.outcomeData?.kind)

// ── the classes, each a function of the mounted panel → the transcript ──
const CASES = {
  compoundIdeal: async () => { const { say } = p.mount(...ONE()); await say('Put RSI under price and make it a little taller') },
  compoundStop: async () => { const { say } = p.mount(...ONE()); await say('Create four daily charts for SPY, QQQ, NVDA and TSLA, make the 50 purple and the 20 thicker, then add rsi to all of them') },
  excludedFollowUp: async () => {
    const [widgets, syms] = TOP()
    const { say, board } = p.mount(widgets, syms)
    const add = board.widgetOps.add
    board.widgetOps.add = (type, slot, init) => add(type, slot, type === 'chart' ? { ...(init || {}), opts: { settings: bareSettings() } } : init)
    p.st.envelopes.push(p.env('apply', [
      { action: 'widget.add', target: 'workspace', args: { type: 'chart', as: 'n0' } },
      { action: 'widget.add', target: 'workspace', args: { type: 'chart', as: 'n1' } },
      { action: 'chart.setSymbol', target: 'n0', args: { symbol: 'NVDA' } },
      { action: 'chart.setSymbol', target: 'n1', args: { symbol: 'AMD' } },
      { action: 'indicator.add', target: 'n0', args: ema(9) },
      { action: 'indicator.add', target: 'n1', args: ema(9) },
    ]))
    await say('open NVDA and AMD charts with the 9 ema on every chart except the AMD one')
  },
  dependency: async () => {
    const [widgets, syms] = TOP()
    const { say, board } = p.mount(widgets, syms)
    const add = board.widgetOps.add
    board.widgetOps.add = (type, slot, init) => add(type, slot, type === 'chart' ? { ...(init || {}), opts: { settings: bareSettings() } } : init)
    p.st.envelopes.push(p.env('apply', [
      { action: 'widget.add', target: 'workspace', args: { type: 'chart', as: 'n0' } },
      { action: 'widget.add', target: 'workspace', args: { type: 'chart', as: 'n1' } },
      { action: 'chart.setSymbol', target: 'n0', args: { symbol: 'NVDA' } },
      { action: 'chart.setSymbol', target: 'n1', args: { symbol: 'AMD' } },
      { action: 'indicator.add', target: 'n1', args: ema(9) },
      { action: 'indicator.add', target: 'n1', args: ema(20) },
    ]))
    await say('open NVDA and AMD charts with the 9 and 20 ema on every chart except the AMD one')
  },
  unsaved: async () => {
    const [w, sy] = ONE()
    const { say } = p.mount(w, sy, { layouts: { entries: [{ id: 1, name: 'Main', kind: 'yours', scope: 'user' }], active: 1, boards: { 1: w } } })
    p.st.persist = async () => { throw new Error('offline') }
    await say('make this monthly')
  },
  notDone: async () => {
    const { say } = p.mount(...ONE())
    p.st.envelopes.push(p.env('apply', [{ action: 'chart.setTimeframe', target: 'c', args: { timeframe: '1W' } }]))
    await say('Change the QQQ chart to the weekly timeframe and email me a screenshot of it.')
  },
  droppedClause: async () => {
    const { say } = p.mount(...ONE())
    p.st.envelopes.push(p.env('apply', [{ action: 'chart.setTimeframe', target: 'c', args: { timeframe: '1W' } }]))
    await say(DROP)
  },
  deferredDrop: async () => {
    const { say } = p.mount(...ONE())
    p.st.envelopes.push(p.env('apply', [{ action: 'chart.setTimeframe', target: 'c', args: { timeframe: '1W' } }, { action: 'indicator.add', target: 'c', args: { defId: 'rsi' } }]))
    await say(DROP)
  },
  idealModel: async () => {
    const { say } = p.mount(...ONE())
    // the ideal plan: one op per clause
    p.st.envelopes.push(p.env('apply', [{ action: 'chart.setTimeframe', target: 'c', args: { timeframe: 'W' } }, { action: 'indicator.add', target: 'ixe:c', args: { defId: 'rsi', inputs: null } }]))
    await say(DROP)
  },
}
async function run(name, mode) {
  setMode(mode)
  await CASES[name]()
  return { transcript: plain(p.transcript()), blocks: blocks(), rows: ledgerRows(), kinds: recordKinds() }
}

const EXPECT = {
  compoundIdeal: ['All 2 steps done.', 'Done: “Put RSI under price”.', 'Done: “make it a little taller”.'],
  compoundStop: ['1 of 3 steps done, 2 not done.', 'Done: “Create four daily charts for SPY, QQQ, NVDA and TSLA”.', 'Not done: “make the 50 purple and the 20 thicker” — Chart (SPY) has nothing that matches “the 50”.', 'Not started: “add rsi to all of them” — I stopped at an earlier step.'],
  excludedFollowUp: ['2 of 3 steps done, 1 not done.', 'Done: the first part of your request (above).', 'Done: the change to Chart (NVDA).', 'Not done: the change to Chart (AMD) — it would have changed a chart you asked me to leave alone.'],
  dependency: ['1 of 3 steps done, 2 not done.', 'Done: the first part of your request (above).', 'Not done: the change to Chart (AMD) — it would have changed a chart you asked me to leave alone.', 'Not done: the change to Chart (AMD) — it needed the change to Chart (AMD), which didn’t go through.'],
  unsaved: ['0 of 1 step done, 1 on screen but NOT saved.', 'On screen, NOT saved: “make this monthly”.'],
  notDone: ['1 of 2 steps done, 1 I can’t do.', 'Done: the first part of your request (above).', 'Not done: I can’t send email — UCT Agent can’t email screenshots, charts or anything else.'],
  // S3: a clause no reader takes ("tell me what you think…") means nothing is said about any clause (report-only, 0 false
  // lines on ideal plans) — this legacy drop of "add rsi" is left to PR2b's model items (accountingRemainder.test.js)
  droppedClause: null,
  deferredDrop: ['1 of 2 steps done, 1 not done.', 'Done: the rest of your request (above).', 'Not done: the change to Chart (QQQ) — That target is not on the workspace.'],
  // the ideal plan (the RSI add runs as its follow-up): every step done; S3 — no "Not acted on" line on an ideal plan.
  // (criterion F, owner 11-30) a DONE follow-up of the whole-message step is how UCT carried that request out, not a part the
  // member asked for: one part, done, said by its receipts — no block (the transcript is off's, exactly)
  idealModel: null,
}
// the aggregate sentences the block replaces under `on` (M1-D12) — never said twice
const AGGREGATE = /^(?:All \d+ steps done\.|Done in \d+ steps|Done \d+ of \d+ steps, then stopped|Stopped at “|I stopped there, so I didn’t start)/

describe.skipIf(!!process.env.UCT_TEST_LEDGER)('M1 PR3 · accounting through the real panel (criterion D) (skipped under the shadow census: these tests set the ledger mode themselves, which the census forces to shadow by design)', () => {
  for (const name of Object.keys(CASES)) {
    it(`${name}: on → the block says what every step came to; off → no block; shadow → transcript and records equal off`, async () => {
      const off = await run(name, 'off')
      cleanup(); pinClock(); p = setupPanel(); clearLedgerRows()
      const sh = await run(name, 'shadow')
      cleanup(); pinClock(); p = setupPanel(); clearLedgerRows()
      const on = await run(name, 'on')
      expect(off.blocks).toEqual([])
      expect(sh.blocks).toEqual([])
      expect(sh.transcript).toBe(off.transcript)
      expect(sh.kinds).toEqual(off.kinds)
      if (EXPECT[name] == null) { expect(on.blocks).toEqual([]); expect(on.transcript).toBe(off.transcript); return }
      expect(on.blocks).toHaveLength(1)
      const items = [...screen.getByTestId('agent-accounting').querySelectorAll('[data-testid="agent-accounting-summary"], li')].map(n => n.textContent)
      expect(items).toEqual(EXPECT[name])
      if (name === 'idealModel' || name.endsWith('Ideal')) expect(on.blocks.join(' ')).not.toMatch(/Not acted on/)
      // every step of the row ended as one of the four outcomes, and the block has a line for each
      const row = on.rows.at(-1)
      for (const st of row.steps) expect(['done', 'asked', 'refused', 'unsupported']).toContain(st.outcome?.outcome)
      // S2: a row with an unsaved step never says done for it, nor "All N steps done"
      if (row.steps.some(st => st.outcome?.saved === false || st.saved === false)) expect(on.blocks[0]).not.toMatch(/All \d+ steps done|^Done\./)
      // M1-D12: the block REPLACES the aggregate sentence (never both)
      const agentLines = [...document.querySelectorAll('[data-testid="agent-transcript"] *')].map(n => n.textContent).filter(t => AGGREGATE.test(t) && !t.includes('Done: '))
      expect(agentLines.filter(t => !on.blocks.some(b => b.startsWith(t)))).toEqual([])
    }, 90000)
  }
})
