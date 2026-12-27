// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.e55NamedGaps.test.js
//
// ─── ⭐⭐ ENGINE 55 — THE GRADED CAPTURES BEHIND THE THREE FIXES ───────────────────
//
//   1. `support-and-resistance-multi-time-frame` (RDDT + SPY): every weekly / monthly plot
//      MATCHES now (`tf_merge`); the newest finished bar is withheld by name and is the only
//      bar not compared. ⚰️ It read DIVERGE on 213 bars: `tf` showed each period one bar late.
//   2. McClellan (RDDT + SPY): the bare `ADVN` / `DECN` reads are refused by name at the door
//      (`pine:request`, `other-symbol:bare`) — INCONCLUSIVE. ⚰️ Its Osc plot drew an all-`na`
//      line and read DIVERGE.
//   3. K-clustering (RDDT + SPY): the table it partly draws is NAMED (`objects:not-computable`,
//      with a count), and the run half's reason is said in plain words — INCONCLUSIVE.
//      ⚰️ The table drew its header and silently left out the cells whose values were
//      unknown: DIVERGE. Making it exact (a bigger last-bar budget, nested
//      `__uct_runtime_at`) is NOT this engine's work.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import path from 'node:path'
import { gradeCapture, loadCapture } from './harness'
import { toProductBars } from './ourSide'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import { objectReaderFor } from '../../objectColumns'
import { evaluateObjects } from '../../objectRuntime'
import { hostObjectRun, hostObjectReaderOpts } from '../../runHalfObjectRail'
import { runtimeUnknownSentence, RUNTIME_UNKNOWN_KEY } from '../../ast/objectLoss'

const H = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const grade = (f) => gradeCapture(loadCapture(path.join(H, f)).capture)

beforeAll(() => { vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1') })
afterAll(() => { vi.unstubAllEnvs() })

// ⭐ REVIEW L3 — both captures end on a FRIDAY (2026-10-02), a finished bar that certainly closes
// its week: the WEEKLY plots now draw and grade it. ⭐⭐ ENGINE 151 — the MONTHLY plots do too: October is not over, so the
// bar reads September's value, and TradingView drew the same in both captures.
describe('1 — S&R multi time frame: every plot MATCHES, the newest finished bar included', () => {
  for (const f of ['support-and-resistance-multi-time-frame-rddt-1d-2026-10-02.json',
    'support-and-resistance-multi-time-frame-spy-1d-2026-10-02.json']) {
    it(f, () => {
      const { verdict } = grade(f)
      expect(verdict.verdict, verdict.reason).toBe('MATCH')
      const plots = verdict.plots || []
      expect(plots.length).toBe(6)
      for (const p of plots) expect(p.verdict, `${p.title}: ${p.reason}`).toBe('MATCH')
      const htf = plots.filter((p) => /Weekly|Monthly/.test(p.title))
      expect(htf.length).toBe(4)
      for (const p of htf) {
        expect(p.withheldNewest, p.title).toBe(undefined)
        expect(p.stats.oursUnread, p.title).toBe(0)                 // every bar compared
        expect(p.stats.steady.compared, p.title).toBeGreaterThan(500)
      }
    }, 120000)
  }
})

// ⭐ (owner 2026-12-26) FLIPPED: a bare `ADVN` is drawn from UCT's own counts; a capture holds none of ours, so it is not graded, by name
describe('2 — McClellan: the breadth reads are UCT\'s own counts, and a capture that recorded none is not graded', () => {
  for (const f of ['mcclellan-indicators-rddt-1d-2026-09-28.json', 'mcclellan-indicators-spy-1d-2026-10-03.json']) {
    it(f, () => {
      const { verdict, ours } = grade(f)
      expect(verdict.verdict, verdict.reason).toBe('INCONCLUSIVE')
      expect(ours.refusal).toContain('other symbol ADVN: UCT breadth rows (USI~ADVN.NY) were not recorded beside this capture')
      expect(ours.refusal).toContain('other symbol DECN: UCT breadth rows (USI~DECL.NY) were not recorded beside this capture')
      expect((verdict.plots || []).some((p) => p.verdict === 'DIVERGE')).toBe(false)
    }, 120000)
  }
})

describe('3 — K-clustering: the run half is served, the table agrees with TradingView, the lines are NAMED', () => {
  // ⭐ census wave 3 (2026-12-10): the last bar's 800,777 instructions are inside `INSTRUCTIONS_PER_BAR` now
  // (`limits.js`), so the run half is served and the table is drawn whole; until then it was partly drawn and the
  // run half's reason was said ("too heavy"). That sentence's own rails are the synthetic ones below.
  for (const f of ['k-clustering-rddt-1d-2026-09-28.json', 'k-clustering-spy-1d-2026-10-03.json']) {
    it(`${f}: graded INCONCLUSIVE on the lines alone (withheld by name), every other family agrees, never DIVERGE`, () => {
      const { verdict } = grade(f)
      expect(verdict.verdict, verdict.reason).toBe('INCONCLUSIVE')
      expect(verdict.objects.verdict).toBe('INCONCLUSIVE')
      expect(verdict.objects.reason).toMatch(/^our lines are withheld by name \(objects:not-computable[\s\S]*every other object family's counts and texts agree$/)
    }, 120000)
  }

  it('the run half is served: the table is drawn whole, only the lines and fills are named, and no run-half reason is said', () => {
    const cap = loadCapture(path.join(H, 'k-clustering-rddt-1d-2026-09-28.json')).capture
    const bars = toProductBars(cap)
    const d = memberPaneDefinition({ source: cap.source.text, id: 'u_e55kc', name: 'kc' })
    expect(d.ok).toBe(true)
    const reader = objectReaderFor(d.definition, bars, { tf: 'D', symbol: { ticker: 'RDDT', exchange: 'NYSE' },
      newestBarIsForming: false, historyFromListing: true })
    expect(reader.runtime).toEqual({ served: true, reason: null })
    const run = evaluateObjects(reader.program, { barCount: bars.length, readNode: reader.readNode, readTime: reader.readTime,
      readUnknown: reader.readUnknown, readUnknownOther: reader.readUnknownOther, offListing: false,
      unknownBecause: runtimeUnknownSentence(reader.runtime) })
    expect(run.withheldBy['objects:not-computable']).toEqual(['line', 'linefill'])
    expect(run.withheldWhy[RUNTIME_UNKNOWN_KEY]).toBeUndefined()
    expect((run.live || []).some((o) => o.family === 'table')).toBe(true)
  }, 120000)

  it('the BINDER evaluation path (`hostObjectRun`) agrees: served, no run-half reason', () => {
    const cap = loadCapture(path.join(H, 'k-clustering-rddt-1d-2026-09-28.json')).capture
    const bars = toProductBars(cap)
    const d = memberPaneDefinition({ source: cap.source.text, id: 'u_e55kc', name: 'kc' })
    const host = hostObjectRun(d.definition, bars, hostObjectReaderOpts({ tf: 'D', symbol: { ticker: 'RDDT', exchange: 'NYSE' },
      newestBarIsForming: false, historyFromListing: true }, undefined))
    expect(host.reader.runtime).toEqual({ served: true, reason: null })
    expect(host.run.withheldWhy[RUNTIME_UNKNOWN_KEY]).toBeUndefined()
    expect(host.run.withheldBy['objects:not-computable']).not.toContain('table')
  }, 120000)

  it('runtimeUnknownSentence: plain words, null when served or absent', () => {
    expect(runtimeUnknownSentence({ served: false, reason: 'runtime:INSTRUCTIONS_PER_BAR' })).toBe('This script’s last-bar calculation is too heavy to run yet.')
    expect(runtimeUnknownSentence({ served: true, reason: null })).toBe(null)
    expect(runtimeUnknownSentence(null)).toBe(null)
  })
})
