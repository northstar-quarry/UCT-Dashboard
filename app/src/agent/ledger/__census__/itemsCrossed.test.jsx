// M1 PR2b — THE MASTER GAP, CLOSED BY THE MODEL'S ITEMS (shadow). The five phrasings PR2a pinned (masterCrossedGap.test.jsx),
// each with a model plan that CROSSES the two charts — now with the step `items` the server asks for under `on` (scripted here:
// no model call). With items, every request is in steps that have the member's own spans, so T1 judges it:
//   crossed (the op on the other chart; the claim honest)   → T1 asks or cards (and no T3: the plan is mapped)
//   crossed (the claim wrong too: the model misread)         → T1 and T2
//   ideal   (each op on the chart its words name)            → no T1, no T2, no T3: no new question
//   items that fail the checks (a quote never typed)          → no items: the derived steps, exactly PR2a's T3 row
// Shadow changes nothing the member sees: the board is written as master writes it, in every row.
import { describe, it, expect, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { setupPanel, TWO } from '../../testing/panelHarness'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger } from '../ledger'
import GAP_SRC from './masterCrossedGap.test.jsx?raw'           // (its text: importing a test file would run its tests twice)
import { checkItems, normalize, spanOf } from '../items'
import CONTRACT from '../../contract/ledger.contract.json'

afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })

// each phrasing's two steps in the member's words: [the NVDA (weekly) step, the AMD (monthly) step]
const QUOTES = {
  'switch NVDA to weekly and AMD to monthly': ['switch NVDA to weekly', 'AMD to monthly'],
  'NVDA weekly please, and AMD monthly': ['NVDA weekly please', 'AMD monthly'],
  'could you set NVDA to a weekly view and AMD to a monthly one': ['set NVDA to a weekly view', 'AMD to a monthly one'],
  'weekly for NVDA, monthly for AMD': ['weekly for NVDA', 'monthly for AMD'],
  'give NVDA the weekly timeframe and give AMD the monthly timeframe': ['give NVDA the weekly timeframe', 'give AMD the monthly timeframe'],
}

const CROSSED_PHRASINGS = Object.keys(QUOTES)

async function run(text, mode, shape) {
  _resetLedger(); _setLedgerTestMode(mode)
  const p = setupPanel()
  const m = p.mount(...TWO())
  const refOf = (b, label) => b.context.charts.find(c => c.label === label).ref
  p.st.envelopes.push((b) => {
    const N = refOf(b, 'Chart (NVDA)'); const A = refOf(b, 'Chart (AMD)')
    const [qn, qa] = QUOTES[text]
    const tf = (ref, t) => ({ action: 'chart.setTimeframe', target: ref, args: { timeframe: t } })
    const ideal = shape === 'ideal'
    const ops = ideal ? [tf(N, 'W'), tf(A, 'M')] : [tf(A, 'W'), tf(N, 'M')]
    const claimN = shape === 'crossed-claim' ? A : N          // the model's reading of the words "NVDA"
    const claimA = shape === 'crossed-claim' ? N : A
    const items = [
      { id: 's1', quote: shape === 'lying' ? 'switch TSLA to weekly' : qn, kind: 'new', ops: [0], targets: [{ quote: 'NVDA', ref: claimN }], depends_on: [] },
      { id: 's2', quote: qa, kind: 'new', ops: [1], targets: [{ quote: 'AMD', ref: claimA }], depends_on: [] },
    ]
    return { ...p.env('apply', ops), items }
  })
  await m.say(text)
  await p.idle()
  const w = (id) => m.board.state.widgets.find(x => x.id === id)
  const tfOf = (id) => w(id)?.opts?.settings?.tf || w(id)?.opts?.tf
  // (the clock is not the transcript: two runs straddle a minute boundary — every time stamp normalised)
  const out = { turns: p.turns(), transcript: p.transcript().replace(/\d{1,2}:\d{2}\s?[AP]M/g, '<t>'), nvda: tfOf('cl'), amd: tfOf('cr'), census: ledgerCensus() }
  cleanup(); _setLedgerTestMode(null)
  return out
}

const t1Judged = (tc) => (tc.T1.ask || 0) + (tc.T1.card || 0) === 1

describe('PR2b: with the model items, the five crossed phrasings are judged by T1 (shadow)', () => {
  it('the five are the five PR2a pinned', () => {
    const pinned = [...GAP_SRC.slice(GAP_SRC.indexOf('CROSSED_PHRASINGS = ['), GAP_SRC.indexOf(']', GAP_SRC.indexOf('CROSSED_PHRASINGS = ['))).matchAll(/'([^']+)'/g)].map(x => x[1])
    expect(pinned).toEqual(CROSSED_PHRASINGS)
  })
  for (const text of CROSSED_PHRASINGS) {
    it(`crossed, honest claim — ${text}`, async () => {
      const off = await run(text, 'off', 'crossed-op')
      expect([off.nvda, off.amd]).toEqual(['M', 'W'])            // master, items or not: written the wrong way round
      const sh = await run(text, 'shadow', 'crossed-op')
      expect([sh.nvda, sh.amd]).toEqual(['M', 'W'])              // shadow changes nothing
      expect(sh.transcript).toBe(off.transcript)
      const tc = sh.census.targetChecks
      expect(tc.items).toBe(1)
      expect(t1Judged(tc)).toBe(true)                            // T1 judges it from the items' spans
      expect(tc.T2).toEqual({})                                  // the claim matches the words
      expect(tc.T3).toEqual({})                                  // mapped: nothing left for T3
      expect(sh.census.orphans).toBe(0)
    }, 60000)
    it(`crossed, wrong claim — ${text}`, async () => {
      const tc = (await run(text, 'shadow', 'crossed-claim')).census.targetChecks
      expect(t1Judged(tc)).toBe(true)
      expect((tc.T2.ask || 0) + (tc.T2.card || 0)).toBe(1)       // T2: the model's claimed chart is not the words' chart
    }, 60000)
    it(`ideal — ${text}`, async () => {
      const sh = await run(text, 'shadow', 'ideal')
      expect([sh.nvda, sh.amd]).toEqual(['W', 'M'])
      const tc = sh.census.targetChecks
      expect(tc.items).toBe(1)
      expect([tc.T1, tc.T2, tc.T3]).toEqual([{}, {}, {}])        // no new question, and T3 no longer cards an ideal plan
      expect(tc.ok).toBe(tc.calls)
      expect(sh.census.orphans).toBe(0)
    }, 60000)
  }
  it('items that fail the checks are no items: the derived steps, PR2a\'s T3 row', async () => {
    const text = CROSSED_PHRASINGS[0]
    const tc = (await run(text, 'shadow', 'lying')).census.targetChecks
    expect([tc.items, tc.itemsRejected]).toEqual([0, 1])
    expect(tc.T3).toEqual({ card: 1 })
    expect(tc.T1).toEqual({})
  }, 60000)
})

describe('PR2b: the browser twin of ledger_check gives the server\'s answers (contract/ledger.contract.json)', () => {
  for (const [raw, want] of CONTRACT.normalize) it(`normalize ${JSON.stringify(raw)}`, () => expect(normalize(raw)).toBe(want))
  for (const c of CONTRACT.check) {
    it(c.about, () => expect(checkItems(c.items, c.n_ops, c.message, c.valid_refs)).toEqual({ ok: c.ok, codes: c.codes }))
  }
  it('a quote\'s span is its own words in the message, case and spacing aside', () => {
    const msg = 'Make the “NVDA” chart   WEEKLY'
    const s = spanOf('make the "nvda" chart weekly', msg)
    expect(msg.slice(s.start, s.end)).toBe(msg)
    const t = spanOf('NVDA', 'switch NVDA to weekly')
    expect([t.start, t.end]).toEqual([7, 11])
    expect(spanOf('TSLA', 'switch NVDA to weekly')).toBe(null)
  })
})
