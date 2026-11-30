// M1 PR1 — GENERATED ROWS (design §5, criterion B): every generated shape on the real panel, ledger OFF and SHADOW.
//   F   the transcript and every Agent request body are byte-identical off vs shadow (the timings excepted)
//   B   shadow: one closed row per message, no orphan, every step terminal or waiting, schema-valid, every record counted
// A summary line (steps by source, outcomes, unaccounted, ledger µs) is printed for the shadow report.
import { describe, it, expect, afterEach, afterAll, beforeAll, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { setupPanel, TWO, FOUR } from '../../testing/panelHarness'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger } from '../ledger'
import { schemaProblems } from '../validate'
import { generateRows, planFor } from './shapes'

const TIMINGS = new Set(['latency_ms', 'visible_ms', 'verified_ms'])
const wire = (calls) => JSON.stringify(calls.filter(c => c[0] === 'POST' && String(c[1]).startsWith('/api/agent/')), (k, v) => (TIMINGS.has(k) ? undefined : v))
const MOUNT = { two: () => TWO(), four: () => FOUR() }
const ROWS = generateRows()
const tally = { rows: 0, steps: 0, bySource: {}, byOutcome: {}, unaccounted: 0, modelRows: 0, us: [], byVariant: {} }

// ⛔ (CI run 46325447398, shard 11/12 at 00:09Z) ONE "NOW" FOR BOTH RENDERS. The off and shadow renders of a row each stamp
// their lines (agent/chatTime stampText: "10:14 PM" today, "Yesterday at 10:14 PM" before it): a run that straddled midnight
// rendered one as "Yesterday at" and the byte-identical transcript check failed on the clock, not the ledger. Only `Date` is
// faked, pinned to a local midday and still advancing with real time (the panel's timers, its idle waits and
// performance.now stay real), so a whole shard's rows stay inside one day whatever the wall clock says.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
  vi.setSystemTime(new Date(2026, 10, 25, 12, 0, 0))
})
afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })
afterAll(() => {
  vi.useRealTimers()
  const us = tally.us.sort((a, b) => a - b)
  const q = (f) => us[Math.min(us.length - 1, Math.floor(f * us.length))] ?? 0
  console.log(`M1-GEN rows=${tally.rows} steps=${tally.steps} model-asked=${tally.modelRows} unaccounted=${tally.unaccounted} bySource=${JSON.stringify(tally.bySource)} byOutcome=${JSON.stringify(tally.byOutcome)} byVariant=${JSON.stringify(tally.byVariant)} ledger_us p50=${q(0.5)} p95=${q(0.95)} max=${us[us.length - 1] ?? 0}`)
})

async function run(row, mode) {
  _resetLedger(); _setLedgerTestMode(mode)
  const p = setupPanel()
  const { say } = p.mount(...MOUNT[row.board]())
  p.st.envelopes.push(b => p.env('apply', planFor(row)(b)))
  await say(row.text)
  await p.idle()
  const out = { transcript: p.transcript().replace(/\d{1,2}:\d{2}\s?[AP]M/g, '<time>'), calls: wire(p.st.calls), turns: p.turns(),
    records: p.st.calls.filter(c => c[1] === '/api/agent/record').length, census: ledgerCensus() }
  cleanup(); _setLedgerTestMode(null)
  return out
}

describe('generated rows: shadow = off, one closed row per message', () => {
  for (const row of ROWS) {
    it(row.id, async () => {
      const off = await run(row, 'off')
      const sh = await run(row, 'shadow')
      expect(off.census.rows).toEqual([])
      expect(sh.transcript).toBe(off.transcript)
      expect(sh.calls).toBe(off.calls)
      expect(sh.turns).toBe(off.turns)                                      // G: never an extra model call
      const c = sh.census
      expect(c.orphans).toBe(0); expect(c.open).toBe(false); expect(c.unmapped).toBe(0)
      expect(c.rows).toHaveLength(1)
      const r = c.rows[0]
      expect(schemaProblems(r)).toEqual([])
      expect(r.closed).toBe(true)
      for (const s of r.steps) expect(['terminal', 'waiting']).toContain(s.status)
      expect(Object.values(r.census.records).reduce((a, n) => a + n, 0)).toBe(sh.records)
      tally.rows += 1; tally.steps += r.steps.length; if (sh.turns) tally.modelRows += 1
      tally.us.push(...c.timings)
      for (const s of r.steps) {
        tally.bySource[s.spanSource] = (tally.bySource[s.spanSource] || 0) + 1
        const o = s.outcome ? `${s.outcome.outcome}/${s.outcome.cause}` : 'unaccounted'
        tally.byOutcome[o] = (tally.byOutcome[o] || 0) + 1
        if (!s.outcome) tally.unaccounted += 1
      }
      const v = (tally.byVariant[row.variant] ||= {})
      v[r.final?.outcome || 'none'] = (v[r.final?.outcome || 'none'] || 0) + 1
    }, 60000)
  }
})
