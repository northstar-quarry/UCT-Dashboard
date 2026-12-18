// (2026-12-18) A MOVING GLOBAL READ AT AN OFFSET INSIDE A FUNCTION IS THE CALL'S OWN HISTORY, ON THE HOST LANE TOO.
//
// Capture vw-fn-global-window-v5 (NYSE:RDDT and AMEX:SPY 1D, 2026-12-11), row V01: `g` is a `var` raised by one on every
// bar, and `v01() => g[1]` is called on even bars only. TradingView draws 1, 3, 5: `g` as it stood at the PREVIOUS CALL.
// The host lane read the bar before (2, 4, 6) and DIVERGED on every even bar. It is refused by name now (`pine:block`),
// as a `ta.*` in such a body already was (V02). V03 and V04 (a function called on every bar) still MATCH.
// `objectFnInline.js::mutableRootGlobalsFor`, read by `pine.js::historyFnsOf`.
import { describe, it, expect, afterEach } from 'vitest'
import path from 'node:path'
import process from 'node:process'
import { loadCapture } from './harness'
import { runOurSide } from './ourSide'
import { compareCapture } from '../../../../../../../tools/vendor_harness/compare.mjs'
import { __ignoreHostKnownDivergenceForTests, __resetHostKnownDivergence } from '../../hostKnownDivergence'

afterEach(() => __resetHostKnownDivergence())

describe('vw-fn-global-window-v5: a global\'s history inside a function that does not run on every bar', () => {
  for (const s of ['rddt', 'spy']) {
    it(`${s}: V01 is refused by name, never drawn a bar off; the rows a capture proves still MATCH`, () => {
      __ignoreHostKnownDivergenceForTests()   // the list names this script while V01 diverges: this asks the engine itself
      const { capture } = loadCapture(path.resolve(process.cwd(), `../tests/fixtures/vendor/harness/vw-fn-global-window-v5-${s}-1d-2026-12-11.json`))
      const ours = runOurSide(capture)
      expect(ours.ok, ours.refusal).toBe(true)
      const by = Object.fromEntries(compareCapture(capture, ours).plots.map((p) => [p.title, p]))
      expect(by.V01_global_hist_in_fn_even_bars.verdict).toBe('INCONCLUSIVE')
      expect(by.V01_global_hist_in_fn_even_bars.reason).toMatch(/pine:block/)
      expect(by.V02_change_of_global_in_fn_even_bars.reason).toMatch(/pine:block/)
      for (const t of ['A00_bar_index_CONTROL', 'V03_change_right_of_and_in_fn', 'V04_global_hist_in_body_block_some_calls']) {
        expect(by[t].verdict, t).toBe('MATCH')
      }
    }, 120000)
  }
})
