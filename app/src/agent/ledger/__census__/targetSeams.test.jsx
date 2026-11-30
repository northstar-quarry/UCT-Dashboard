// M1 PR2a — the seams on the REAL panel (shadow): the model seam runs the per-step check on the plan's final ops, the ledger counts
// what the check WOULD do (`on` is unreachable: nothing is asked or carded), and the transcript and every request body are
// byte-identical to off. A legacy model plan carries no items before PR2b, and the clauses of a message the instant readers do
// not take (that is why it reached the model) cannot be read into derived steps — so a plan writing two charts from such a
// message is T3 (card): recorded only, shadow-only until PR2b (S5) — the T3 rate the shadow report measures. T1 stays quiet.
import { describe, it, expect, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { setupPanel, TWO } from '../../testing/panelHarness'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger } from '../ledger'
import { schemaProblems } from '../validate'

afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })
const TIMINGS = new Set(['latency_ms', 'visible_ms', 'verified_ms'])
const wire = (calls) => JSON.stringify(calls.filter(c => c[0] === 'POST' && String(c[1]).startsWith('/api/agent/')), (k, v) => (TIMINGS.has(k) ? undefined : v))
const tf = (b, label, t) => ({ action: 'chart.setTimeframe', target: b.context.charts.find(c => c.label === label).ref, args: { timeframe: t } })

async function run(mode, plan, text) {
  _resetLedger(); _setLedgerTestMode(mode)
  const p = setupPanel()
  const { say } = p.mount(...TWO())
  p.st.envelopes.push(b => p.env('apply', plan(b)))
  await say(text)
  await p.idle()
  const out = { transcript: p.transcript().replace(/\d{1,2}:\d{2}\s?[AP]M/g, '<time>'), calls: wire(p.st.calls), census: ledgerCensus() }
  cleanup(); _setLedgerTestMode(null)
  return out
}
// (a phrasing every T0 rail lets through — the probe of 11-29: the crossed plan below is applied SILENTLY on master)
const TEXT = 'switch NVDA to weekly and AMD to monthly'

describe('the model seam in shadow', () => {
  it('a CROSSED plan: it WOULD be carded (T3, pre-PR2b); off = shadow byte for byte', async () => {
    const crossed = (b) => [tf(b, 'Chart (AMD)', 'W'), tf(b, 'Chart (NVDA)', 'M')]
    const off = await run('off', crossed, TEXT)
    const sh = await run('shadow', crossed, TEXT)
    expect(sh.transcript).toBe(off.transcript)
    expect(sh.calls).toBe(off.calls)
    const tc = sh.census.targetChecks
    expect(tc.byPath.model).toBe(1)
    expect(tc.T3).toEqual({ card: 1 })
    expect(tc.T1).toEqual({})
    const [row] = sh.census.rows
    expect(schemaProblems(row)).toEqual([])
  }, 60000)
  it('the IDEAL plan: no T1 / T2 ask (no new question); the same pre-PR2b T3 card is the measured rate', async () => {
    const ideal = (b) => [tf(b, 'Chart (NVDA)', 'W'), tf(b, 'Chart (AMD)', 'M')]
    const sh = await run('shadow', ideal, TEXT)
    const tc = sh.census.targetChecks
    expect(tc.byPath.model).toBe(1)
    expect([tc.T1, tc.T2]).toEqual([{}, {}])
    expect(tc.T3).toEqual({ card: 1 })
  }, 60000)
  it('one chart written: never T3 (a single-chart write cannot be crossed)', async () => {
    const one = (b) => [tf(b, 'Chart (NVDA)', 'W')]
    const sh = await run('shadow', one, 'switch NVDA to weekly please')
    const tc = sh.census.targetChecks
    expect([tc.T1, tc.T2, tc.T3]).toEqual([{}, {}, {}])
    expect(tc.ok).toBe(1)
  }, 60000)
})
