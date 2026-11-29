// M1 PR1 — THE ROUTE CENSUS (criterion B, S6) on the REAL panel: every member action of the S6 list — a fast change, a
// model plan, an answer, a card Apply (resumes), Cancel / Dismiss, chooseTarget, Undo, a busy drop, an error — run with
// the ledger OFF and in SHADOW. For each:
//   * the transcript and every request body (records, turns, every fetch) are byte-identical off vs shadow (F, S1);
//   * shadow: exactly one new closed row per member action, no orphan, no open row left, every step terminal or waiting,
//     every row valid against the closed schema, and every /api/agent/record body counted in exactly one row's census.
// (the busy drop — a second request in the same tick — cannot come through the panel, which disables itself first: it is
//  pinned at the hook, hookEntries.test.jsx)
// The whole-suite shadow run (UCT_TEST_LEDGER=shadow, shadowSetup.js) extends the same checks to every corpus.
import { describe, it, expect, afterEach, afterAll } from 'vitest'
import { cleanup } from '@testing-library/react'
import { setupPanel, ONE, TWO } from '../../testing/panelHarness'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger } from '../ledger'
import { schemaProblems } from '../validate'

afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })

// the clock beside each line ("UCT Agent7:54 PM…"): two runs of one turn may straddle a minute (a slow, loaded run more often),
// so it is normalised. No word boundary before it: the label runs straight into the digits (the 11-28 flake).
const normaliseClock = (t) => String(t).replace(/\d{1,2}:\d{2}\s?[AP]M/g, '<time>')

const tf = (label, timeframe = 'W') => (b) => ({ action: 'chart.setTimeframe', target: b.context.charts.find(c => c.label === label).ref, args: { timeframe } })

/** Each scenario: (p) => Promise<number of member actions it performs>. */
const SCENARIOS = {
  fast: async (p) => { const { say } = p.mount(...ONE('QQQ')); await say('switch to weekly'); return 1 },
  model: async (p) => {
    const { say } = p.mount(...TWO())
    p.st.envelopes.push(b => p.env('apply', [tf('Chart (NVDA)')(b)]))
    await say('could you please give the nvidia one a slower view, thanks'); return 1
  },
  answer: async (p) => { const { say } = p.mount(...ONE('QQQ')); p.st.envelopes.push(p.env('answer', [], 'It shows QQQ.')); await say('what is this chart showing me right now?'); return 1 },
  cardApply: async (p) => {
    const { say, click } = p.mount(...TWO())
    p.st.envelopes.push(b => ({ ...p.env('propose', [tf('Chart (NVDA)')(b), tf('Chart (AMD)')(b)]), reply: 'Here is the plan.' }))
    await say('could you please give both of them a slower view, thanks')
    await click('Apply'); return 2
  },
  dismiss: async (p) => {
    const { say, click } = p.mount(...TWO())
    p.st.envelopes.push(b => ({ ...p.env('propose', [tf('Chart (NVDA)')(b), tf('Chart (AMD)')(b)]), reply: 'Here is the plan.' }))
    await say('could you please give both of them a slower view, thanks')
    await click('Dismiss'); return 2
  },
  chooseTarget: async (p) => {
    const { say, click } = p.mount(...TWO())
    await say('switch to weekly')
    await click('Chart (AMD)'); return 2
  },
  undo: async (p) => {
    const { say } = p.mount(...ONE('QQQ'))
    await say('switch to weekly'); await say('undo'); return 2
  },
  error: async (p) => {
    const { say } = p.mount(...ONE('QQQ'))
    const base = globalThis.fetch
    globalThis.fetch = async (url, init) => (url === '/api/agent/turn' ? new Response(JSON.stringify({ detail: 'down' }), { status: 503 }) : base(url, init))
    await say('could you please tell me something interesting about this one'); return 1
  },
}

// the Agent's own request bodies (records, turns, every /api/agent POST), with the three wall-clock timings removed — the
// only bytes that legitimately differ between two runs of the same turn (a module's one-time warm-up GETs run once per file)
const TIMINGS = new Set(['latency_ms', 'visible_ms', 'verified_ms'])
const wire = (calls) => JSON.stringify(calls.filter(c => c[0] === 'POST' && String(c[1]).startsWith('/api/agent/')),
  (k, v) => (TIMINGS.has(k) ? undefined : v))

async function run(name, mode) {
  _resetLedger()
  _setLedgerTestMode(mode)
  const p = setupPanel()
  const actions = await SCENARIOS[name](p)
  await p.idle()
  const out = { transcript: normaliseClock(p.transcript()),   // the clock shown beside each line
    calls: wire(p.st.calls), records: p.st.calls.filter(c => c[1] === '/api/agent/record').map(c => c[2]), census: ledgerCensus(), actions }
  cleanup()
  _setLedgerTestMode(null)
  return out
}

const seen = new Set()
let ran = 0
afterAll(() => {
  // non-vacuity, order-free: checked once EVERY scenario has run (a filtered run checks nothing), never as a test reading others
  if (ran !== Object.keys(SCENARIOS).length) return
  for (const k of ['entry:send', 'entry:approve', 'entry:dismiss', 'entry:choice', 'fast', 'model', 'approved', 'undo', 'error']) expect(seen.has(k), k).toBe(true)
})
it('the clock normaliser covers a label running straight into the digits', () => {
  expect(normaliseClock('UCT Agent7:54 PMHey · User12:03 AMswitch')).toBe('UCT Agent<time>Hey · User<time>switch')
})
describe('route census (S6): one row per member action, nothing skips the ledger, shadow = off', () => {
  for (const name of Object.keys(SCENARIOS)) {
    it(name, async () => {
      ran += 1
      const off = await run(name, 'off')
      const sh = await run(name, 'shadow')
      expect(off.census.rows).toEqual([])                                     // off: no row at all
      if (sh.transcript !== off.transcript && globalThis.process?.env?.M1_DEBUG) { let i = 0; while (sh.transcript[i] === off.transcript[i]) i++; console.log('DIFF@', i, JSON.stringify(off.transcript.slice(i - 80, i + 200)), ' VS ', JSON.stringify(sh.transcript.slice(i - 80, i + 200))) }
      expect(sh.transcript).toBe(off.transcript)                              // F: what the member sees
      expect(sh.calls).toBe(off.calls)                                        // F: every request body, byte for byte
      const c = sh.census
      expect(c.orphans, JSON.stringify(c.orphanKinds)).toBe(0)
      expect(c.unmapped).toBe(0)
      expect(c.open).toBe(false)
      expect(c.rows).toHaveLength(sh.actions)
      for (const r of c.rows) {
        expect(schemaProblems(r)).toEqual([])
        expect(r.closed).toBe(true)
        expect(r.steps.length).toBeGreaterThan(0)
        for (const s of r.steps) expect(['terminal', 'waiting']).toContain(s.status)
        for (const pth of r.paths) seen.add(pth)
        seen.add(`entry:${r.entry}`)
      }
      // every record body the panel sent is counted in exactly one row (the late save is its own late event)
      const counted = c.rows.reduce((a, r) => a + Object.values(r.census.records).reduce((x, n) => x + n, 0), 0)
      const sent = sh.records.filter(b => b?.outcomeData?.kind !== 'save-late').length
      expect(counted).toBe(sent)
      if (name === 'cardApply') {
        const [card, apply] = c.rows
        expect(apply.entry).toBe('approve')
        expect(apply.resumes?.row).toBe(card.id)
        expect(card.steps.every(s => s.status === 'terminal')).toBe(true)     // settled by the Apply
      }
      if (name === 'dismiss') expect(c.rows[1]).toMatchObject({ entry: 'dismiss', steps: [{ outcome: { outcome: 'refused', cause: 'member-cancelled' } }] })
      if (name === 'chooseTarget') expect(c.rows[1].entry).toBe('choice')
      if (name === 'error') expect(c.rows[0].paths).toContain('error')
      if (name === 'answer') expect(c.rows[0].steps[0].outcome).toMatchObject({ outcome: 'done', cause: 'answered' })
    }, 60000)
  }
})
