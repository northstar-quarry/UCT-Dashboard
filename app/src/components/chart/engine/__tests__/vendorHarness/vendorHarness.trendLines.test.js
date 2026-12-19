// (2026-12-18, engine 118) trend-lines-supports-and-resistances: ITS DRAWINGS ARE THE RUN'S, AND THEY ARE TRADINGVIEW'S.
//
// The host object program carries none of its drawing steps (they sit in loops it cannot read), so the member door mints
// a RUN HALF, and a run half with nothing of the host's to compare is drawn only on recorded evidence
// (`run-half:no-comparable-objects`, `runHalfRailSeam.js`). The evidence is these two captures (taken 2026-12-18 with the x
// table): every line, box and label agrees with TradingView's field by field, each on the exact bar.
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { loadCapture } from './harness'
import { runOurSide } from './ourSide'
import { compareCapture } from '../../../../../../../tools/vendor_harness/compare.mjs'
import { __permitRuntimePaneForTests } from '../../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../runtimeKill'
import { setRunHalfObjectEvidence, runHalfEvidenceAdmits } from '../../runHalfRailSeam.js'

const flagOf = (rel) => (fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')
  .match(/source\.(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1]
vi.stubEnv(flagOf('src/components/chart/engine/objectsOnlyPaneGate.js'), '1')
vi.stubEnv(flagOf('src/components/chart/engine/runtimePaneGate.js'), '1')
const H = path.resolve(process.cwd(), '../tests/fixtures/vendor/harness')
const ALLOW = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../api/data/pine_runtime_allowlist.json'), 'utf8'))
const RECORD = ALLOW.scripts.find((s) => s.slug === 'trend-lines-supports-and-resistances')
/** The record as `GET /api/user-definitions/runtime-kill` serves it (`runtime_definitions.run_half_evidence`). */
const SERVED = { sha256: RECORD.sha256,
  captures: RECORD.captures.map((c) => ({ capture: c.id, verdict: c.verdict, objectsV2: c.objectsV2 === 'MATCH', runtimeOn: c.runtimePane === 'on' })) }
const graded = (s) => {
  const { capture } = loadCapture(path.join(H, `trend-lines-supports-and-resistances-${s}-1d-2026-12-18.json`))
  const ours = runOurSide(capture)
  return { capture, ours, g: ours.ok ? compareCapture(capture, ours) : null }
}
afterEach(() => setRunHalfObjectEvidence([]))

describe('trend-lines-supports-and-resistances: the run half draws what TradingView draws', () => {
  it('the committed record is two captures, each MATCH with objects v2 MATCH, and it admits', () => {
    expect(RECORD.captures.map((c) => [c.verdict, c.runtimePane, c.objectsV2])).toEqual([['MATCH', 'on', 'MATCH'], ['MATCH', 'on', 'MATCH']])
    setRunHalfObjectEvidence([SERVED])
    expect(runHalfEvidenceAdmits(RECORD.sha256)).toBe(true)
  })
  for (const s of ['rddt', 'spy']) {
    it(`${s}: with its evidence the run half is served, and every drawing agrees field by field, on the exact bar`, () => {
      __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests()
      setRunHalfObjectEvidence([SERVED])
      const { capture, ours, g } = graded(s)
      expect(ours.ok, ours.refusal).toBe(true)
      expect(ours.objects.runHalf).toBe('served')
      expect(g.verdict).toBe('MATCH')
      expect(g.objects.verdict).toBe('MATCH')
      const c = capture.objects.counts
      expect(c.lines + c.labels + c.boxes).toBeGreaterThanOrEqual(9)
    }, 240000)
  }
  it('⛔ CONTROL: without the evidence the run half is refused by name and nothing of the run is drawn', () => {
    __permitRuntimePaneForTests(); __allowEveryRuntimeScriptForTests()
    setRunHalfObjectEvidence([])
    const { ours } = graded('rddt')
    expect(ours.objects.runHalf).toBe('refused')
    expect(ours.objects.runHalfCode).toBe('run-half:no-comparable-objects')
  }, 240000)
})
