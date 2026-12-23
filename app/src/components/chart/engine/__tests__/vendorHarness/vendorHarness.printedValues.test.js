// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.printedValues.test.js
//
// ⭐⭐ ENGINE 135 — five of our own scripts, whole, against TradingView (NYSE:RDDT 1D from its first bar, 692 bars):
//   hist-check-24  timeframe texts and seconds, `array.standardize`, a session that ends at 2400
//   hist-check-33  `up ? f(close)[1] : 0`: `f` runs with the statement, not with the choice (at the root, in a function, right
//                  of `and`; `armplain`, `up ? f(close) : 0`, runs with the choice); lists and a matrix as text
//   hist-check-34  Pine v5: a blank number through `bool()` stays blank; `nz` of a colour not set yet is the first one given
//   hist-check-35  an enum value handed to functions, methods, a record, a list and a map, read a bar back, and as text
//   hist-check-36  the parts of a colour the run holds; a method picked for `int` or `float`, for boxes or lines; a choice that runs
//                  a function only when chosen; `time("D", "")` and `time("W", "")`
import { describe, it, expect, vi, beforeAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { __permitRuntimePaneForTests } from '../../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../runtimeKill'
import { __admitEveryRunHalfForTests } from '../../runHalfRailSeam'
import { compareCapture } from '../../../../../../../tools/vendor_harness/compare.mjs'
import { loadCapture, HARNESS_DIR } from './harness'
import { runOurSide } from './ourSide'

describe('printed values and a past read in a choice, as TradingView draws them', () => {
  beforeAll(() => {
    const flagOf = (rel) => (fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8').match(/source\.(VITE_[A-Z0-9_]+)\s*===\s*'1'/) || [])[1]
    vi.stubEnv(flagOf('src/components/chart/engine/objectsOnlyPaneGate.js'), '1')
    vi.stubEnv(flagOf('src/components/chart/engine/runtimePaneGate.js'), '1')
    __permitRuntimePaneForTests()
    __allowEveryRuntimeScriptForTests()
    __admitEveryRunHalfForTests()
  })
  for (const [id, rows, labels] of [
    [24, ['in', 't2400', 't2400same', 't0000', 'treg'], 9],
    [33, ['armroot', 'armfn', 'block', 'armplain', 'andarm', 'root'], 7],
    [34, ['k', 'nak', 'bf', 'notb', 'pick', 'col', 'col2', 'armroot'], 3],
    [35, ['s1', 's2', 'f1', 'f2', 'a1', 'a2', 'a3', 'a4', 'm1', 'm2', 'h1', 'h2', 'h3', 'i1', 't1'], 3],
    [36, ['c1', 'c2', 'c3', 'c4', 'c5', 'n1', 'n2', 'g1', 'g2', 'v1', 'v2', 'o1', 'o2', 'o3', 'w1', 'w2', 'd1', 'd2', 'd3'], 1],
  ]) {
    it(`hist-check-${id}: every plot and every label`, () => {
      const { capture } = loadCapture(path.join(HARNESS_DIR, `hist-check-${id}-rddt-1d-2026-12-22.json`))
      expect(capture.objects.records.labels.length).toBe(labels)
      const ours = runOurSide(capture)
      expect(ours.ok, JSON.stringify(ours.refusal)).toBe(true)
      const got = compareCapture(capture, ours)
      expect(got.plots.map((p) => [p.title, p.verdict])).toEqual(rows.map((t) => [t, 'MATCH']))
      expect(got.objects.verdict, JSON.stringify(got.objects.texts)).toBe('MATCH')
    }, 120000)
  }
})
