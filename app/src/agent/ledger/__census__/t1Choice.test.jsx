// M1 — T1's "Apply as I read it" CHOICE (design §1.3 T1; closes PR2b's known gap 1). Under `on`, a CROSSED plan with exactly one
// reading that fits every step is ASKED, not carded: "I read each part of your request as being about these charts: …", with
// "Apply as I read it" (exactly the re-aimed ops — each op on the chart its own words name) and Cancel (writes nothing). The
// choice is a card BUTTON, never words. End to end on the panel; `on` through the flag's test seam (cap lifted, this file only).
// The plan: "switch NVDA to weekly and AMD to monthly", the model's ops crossed (AMD weekly, NVDA monthly), honest items.
import { describe, it, expect, afterEach, vi } from 'vitest'
import process from 'node:process'
import { cleanup, screen } from '@testing-library/react'
import { setupPanel, TWO } from '../../testing/panelHarness'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger } from '../ledger'

vi.mock('../flag', async (orig) => {
  const m = await orig()
  let forced = null
  return { ...m, ledgerMode: () => forced ?? m.ledgerMode(), _setLedgerTestMode: (x) => { forced = x } }
})
afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })

const TEXT = 'switch NVDA to weekly and AMD to monthly'
async function run(mode, pick = null) {
  _resetLedger(); _setLedgerTestMode(mode === 'off' ? null : mode)
  const p = setupPanel()
  const m = p.mount(...TWO())
  p.st.envelopes.push((b) => {
    const ref = (label) => b.context.charts.find(c => c.label === label).ref
    const tf = (r, t) => ({ action: 'chart.setTimeframe', target: r, args: { timeframe: t } })
    const env = p.env('apply', [tf(ref('Chart (AMD)'), 'W'), tf(ref('Chart (NVDA)'), 'M')])          // crossed
    env.items = [
      { id: 's1', quote: 'switch NVDA to weekly', kind: 'new', ops: [0], targets: [{ quote: 'NVDA', ref: ref('Chart (NVDA)') }], depends_on: [] },
      { id: 's2', quote: 'AMD to monthly', kind: 'new', ops: [1], targets: [{ quote: 'AMD', ref: ref('Chart (AMD)') }], depends_on: [] }]
    return env
  })
  await m.say(TEXT)
  await p.idle()
  const tfOf = (id) => { const w = m.board.state.widgets.find(x => x.id === id); return w?.opts?.settings?.tf || w?.opts?.tf || 'D' }
  const asked = { apply: !!screen.queryByRole('button', { name: 'Apply as I read it' }), cancel: !!screen.queryByRole('button', { name: 'Cancel' }),
    text: screen.getByTestId('agent-transcript').textContent }
  const before = [tfOf('cl'), tfOf('cr')]
  if (pick) { await m.click(pick); await p.idle() }
  const out = { asked, before, board: [tfOf('cl'), tfOf('cr')], cards: p.proposals().length, turns: p.turns(), tc: ledgerCensus().targetChecks }
  cleanup(); _setLedgerTestMode(null)
  return out
}

describe.skipIf(!!process.env.UCT_TEST_LEDGER)('M1 T1 · the "Apply as I read it" choice under `on` (skipped under the shadow census: these tests set the ledger mode themselves, which the census forces to shadow by design)', () => {
describe('T1 under `on`: "Apply as I read it" / Cancel — a card button, each applying exactly its reading', () => {
  it('the question: each step\'s words and the chart they name; the two choices; nothing written yet', async () => {
    const o = await run('on')
    expect(o.asked.apply).toBe(true)
    expect(o.asked.cancel).toBe(true)
    expect(o.asked.text).toMatch(/I read each part of your request as being about these charts:/)
    expect(o.asked.text).toMatch(/“switch NVDA to weekly” → Chart \(NVDA\)/)
    expect(o.asked.text).toMatch(/“AMD to monthly” → Chart \(AMD\)/)
    expect(o.before).toEqual(['D', 'D'])
    expect(o.cards).toBe(0)
    expect(o.tc.T1).toEqual({ ask: 1 })
  }, 60000)
  it('"Apply as I read it": exactly the reading — NVDA weekly, AMD monthly (each op on the chart its words name)', async () => {
    const o = await run('on', 'Apply as I read it')
    expect(o.board).toEqual(['W', 'M'])
    expect(o.turns).toBe(1)                                      // no second model call: the choice runs the re-aimed ops
  }, 60000)
  it('Cancel: nothing written', async () => {
    const o = await run('on', 'Cancel')
    expect(o.board).toEqual(['D', 'D'])
  }, 60000)
  it('shadow and off: unchanged vs master — the crossed plan is written as master writes it, nothing asked', async () => {
    for (const mode of ['shadow', 'off']) {
      const o = await run(mode)
      expect(o.asked.apply).toBe(false)
      expect(o.board).toEqual(['M', 'W'])
      expect(o.cards).toBe(0)
    }
  }, 60000)
})
})
