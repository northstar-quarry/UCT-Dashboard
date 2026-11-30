// M1 ON-1 — chartSetup.copyLook `to: 'all'` ("Apply to all charts") is judged by the charts its OWN args declare: a SET step over
// every chart of the board (method 'set', declared), never placed by the words. Under `on` it must not raise a false T1 (crossed /
// outside) nor a false T3 (an unplaceable multi-chart plan). A one-chart copyLook (`to: null`) is judged as every other op.
// Measured before the fix (11-30):
//   · panel, a two-clause legacy plan (no items) "switch SPY to weekly and make the other charts look like NVDA": the derived clause
//     reader cannot place the copyLook op, so both ops sat on the whole-message unmapped step; the plan "wrote" SPY + NVDA
//     (writtenOn reports the op's target — the SOURCE) → T3 card under `on`: the SPY timeframe was held on the card, unwritten.
//   · checkSteps, a step whose words point at the charts the copy writes but not its source ("make all charts look like this except
//     this one", the source clicked): grounded {the others}, written {the source} → T1 'outside' → card.
// `on` through the flag's test seam (as enforceT3On.test.jsx), in this file only.
import { describe, it, expect, afterEach, vi } from 'vitest'
import process from 'node:process'
import { cleanup } from '@testing-library/react'
import { setupPanel, FOUR } from '../../testing/panelHarness'
import { registerBuiltins } from '../../builtins'
import { checkSteps } from '../stepTargets'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger } from '../ledger'

vi.mock('../flag', async (orig) => {
  const m = await orig()
  let forced = null
  return { ...m, ledgerMode: () => forced ?? m.ledgerMode(), _setLedgerTestMode: (x) => { forced = x } }
})
afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })

const SYMS = ['SPY', 'QQQ', 'NVDA', 'TSLA']
// plan(R) → the model's ops, R(label) = the chart's ref as the model sees it
async function run(mode, text, plan, { sel = null } = {}) {
  _resetLedger(); _setLedgerTestMode(mode === 'off' ? null : mode)
  const p = setupPanel()
  const m = p.mount(...FOUR(SYMS))
  if (sel) p.select(sel)
  p.st.envelopes.push((b) => p.env('apply', plan((l) => b.context.charts.find(c => c.label === `Chart (${l})`).ref)))
  await m.say(text)
  await p.idle()
  const w = (s) => m.board.state.widgets[SYMS.indexOf(s)]
  const out = {
    turns: p.turns(), cards: p.proposals().length, tc: ledgerCensus().targetChecks,
    tf: Object.fromEntries(SYMS.map(s => [s, w(s)?.opts?.settings?.tf || w(s)?.opts?.tf || 'D'])),
    lines: p.proposals().map(e => e.textContent).join(' '),
  }
  cleanup(); _setLedgerTestMode(null)
  return out
}
const copyAll = (R) => ({ action: 'chartSetup.copyLook', target: R('NVDA'), args: { from: R('NVDA'), to: 'all' } })
const copyOne = (R, onto) => ({ action: 'chartSetup.copyLook', target: R(onto), args: { from: R('NVDA'), to: null } })
const tf = (R, s, t) => ({ action: 'chart.setTimeframe', target: R(s), args: { timeframe: t } })

const TWO_CLAUSE = 'switch SPY to weekly and make the other charts look like NVDA'
const T3_PLAN = (R) => [tf(R, 'SPY', 'W'), copyAll(R)]

describe.skipIf(!!process.env.UCT_TEST_LEDGER)('M1 ON-1 · copyLook to:"all" is a declared set step under `on` (skipped under the shadow census: these tests set the ledger mode themselves, which the census forces to shadow by design)', () => {
  describe('panel, under `on`', () => {
    it('two-clause legacy plan with copyLook to:"all": no false T3 — exactly the card off shows (copyLook is risk confirm: the plan is on its card in every mode)', async () => {
      const on = await run('on', TWO_CLAUSE, T3_PLAN)
      expect(on.turns).toBe(1)
      expect(on.tc.calls).toBe(1)
      expect([on.tc.T1, on.tc.T2, on.tc.T3]).toEqual([{}, {}, {}])
      expect(on.tc.ok).toBe(1)
      expect(on.tf).toEqual({ SPY: 'D', QQQ: 'D', NVDA: 'D', TSLA: 'D' })
      expect(on.cards).toBe(1)
      expect(on.lines).toMatch(/to all 3 other charts \(Apply to all charts\)/)
      const off = await run('off', TWO_CLAUSE, T3_PLAN)
      expect([off.tf, off.cards, off.lines]).toEqual([on.tf, on.cards, on.lines])
    }, 60000)
    it('one clause, the source clicked, "apply this chart\'s look to all charts": judged, no hit, the copy\'s own card', async () => {
      const on = await run('on', 'apply this chart\'s look to all charts', (R) => [copyAll(R)], { sel: 'c2' })
      expect(on.tc.judged).toBe(1)
      expect([on.tc.T1, on.tc.T3]).toEqual([{}, {}])
      expect(on.tc.ok).toBe(1)
      expect(on.cards).toBe(1)
      expect(on.lines).toMatch(/Copy the look of Chart \(NVDA\) to all 3 other charts/)
    }, 60000)
    it('a ONE-chart copyLook (to: null) in the same two-clause plan is still an op the steps must place: T3 card under `on`', async () => {
      const on = await run('on', 'switch SPY to weekly and make QQQ look like NVDA', (R) => [tf(R, 'SPY', 'W'), copyOne(R, 'QQQ')])
      expect(on.tc.T3).toEqual({ card: 1 })
      expect(on.tf.SPY).toBe('D')
      expect(on.cards).toBe(1)
    }, 60000)
  })

  describe('off and shadow: what the member sees is unchanged', () => {
    it('off: no check ran; the plan on its card, nothing written', async () => {
      const o = await run('off', TWO_CLAUSE, T3_PLAN)
      expect(o.tc.calls).toBe(0)
      expect(o.tf.SPY).toBe('D')
      expect(o.cards).toBe(1)
    }, 60000)
    it('shadow: the same as off on the board and the cards; no false T3 counted', async () => {
      const off = await run('off', TWO_CLAUSE, T3_PLAN)
      const sh = await run('shadow', TWO_CLAUSE, T3_PLAN)
      expect([sh.tf, sh.cards, sh.lines]).toEqual([off.tf, off.cards, off.lines])
      expect(sh.tc.calls).toBe(1)
      expect(sh.tc.T3).toEqual({})
    }, 60000)
  })

  describe('checkSteps: the declared set (pure)', () => {
    registerBuiltins()
    const live = [['c1', 'SPY', 'top left'], ['c2', 'QQQ', 'top right'], ['c3', 'NVDA', 'bottom left'], ['c4', 'TSLA', 'bottom right']]
      .map(([r, symbol, position]) => ({ ref: r, symbol, label: `Chart (${symbol})`, position, group: 'N' }))
    const writtenOf = (ops) => new Set(ops.map(o => o.target))
    const check = (message, ops, { sel = null, enforceT3 = true, spanSource = 'model' } = {}) => checkSteps(
      [{ id: 's1', span: { start: 0, end: message.length }, spanSource, ops }], { message, live, sel, disposition: 'apply' }, { writtenOf, enforceT3 })
    const all = { action: 'chartSetup.copyLook', target: 'c3', args: { from: 'c3', to: 'all' } }

    it('words pointing at the other charts but not the source: grounded as the declared set (every chart), no T1', () => {
      const r = check('make all charts look like this except this one', [all], { sel: 'c3' })
      expect(r.hits.T1).toBe(null)
      expect(r.verdict.ok).toBe(true)
      expect(r.verdict.methods.s1).toEqual(['set', 'set', 'set', 'set'])
      expect(r.grounded.get('s1').every(t => t.set?.declared === true)).toBe(true)
    })
    it('the words naming only the other tickers: still no T1', () => {
      const r = check('make SPY, QQQ and TSLA look like this one', [all], { sel: 'c3' })
      expect([r.hits.T1, r.verdict.ok]).toEqual([null, true])
    })
    it('a one-chart copyLook (to: null) onto a chart the words never name is judged normally: T1 outside → card', () => {
      const r = check('make QQQ look like NVDA', [{ action: 'chartSetup.copyLook', target: 'c4', args: { from: 'c3', to: null } }])
      expect(r.hits.T1).toBe('card')
      expect(r.verdict.card).toBeTruthy()
    })
    it('a one-chart copyLook onto the chart its words name: no hit', () => {
      const r = check('make QQQ look like NVDA', [{ action: 'chartSetup.copyLook', target: 'c2', args: { from: 'c3', to: null } }])
      expect([r.hits.T1, r.verdict.ok]).toEqual([null, true])
    })
    it('a step mixing a declared op with a crossed op: the crossed op is still judged (T1), the declared one is not', () => {
      const m = 'switch SPY to weekly'
      const r = checkSteps([{ id: 's1', span: { start: 0, end: m.length }, spanSource: 'model', ops: [{ action: 'chart.setTimeframe', target: 'c2', args: { timeframe: 'W' } }, all] }],
        { message: m, live, disposition: 'apply' }, { writtenOf })
      expect(r.hits.T1).toBe('card')
    })
    it('T3: two unplaced writes besides the declared op still card; the declared op alone with one unplaced write does not', () => {
      const m = 'switch SPY to weekly and make the other charts look like NVDA'
      const whole = (ops) => checkSteps([{ id: 'w', span: { start: 0, end: m.length }, spanSource: 'whole', ops, unmapped: true }],
        { message: m, live, disposition: 'apply' }, { writtenOf, enforceT3: true })
      expect(whole([{ action: 'chart.setTimeframe', target: 'c1', args: { timeframe: 'W' } }, all]).hits.T3).toBe(null)
      expect(whole([{ action: 'chart.setTimeframe', target: 'c1', args: { timeframe: 'W' } }, { action: 'chart.setTimeframe', target: 'c2', args: { timeframe: 'W' } }, all]).hits.T3).toBe('card')
    })
  })
})
