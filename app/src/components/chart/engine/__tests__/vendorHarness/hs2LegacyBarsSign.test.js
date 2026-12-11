// app/src/components/chart/engine/__tests__/vendorHarness/hs2LegacyBarsSign.test.js
//
// Q-HS2 WIRED (2026-12-11): the v1-v3 bare `highestbars` / `lowestbars` take the v4 (non-positive) sign, as
// TradingView runs them (`vw-hs2-v{1,2,3}-highestbars-spy-1d`: 0 on the extreme bar, then -1, -2, …).
// ⭐⭐ RULING (coordinator, owner-delegated, 2026-12-11): a source that comes in through a PINE path with no
// `//@version` and declares itself Pine (`study(` / `strategy(`, `pine.js::pineV1Declared`) is Pine v1, so it takes
// the v1 sign (`pine.js::barsSignVersion`). UCT's own formula box (no `//@version`, no Pine declaration) is NOT Pine
// and keeps the house column, unchanged. Both sides are railed here.
// The production lane (runtime pane dark) is the door this rail grades every bar of the three captures on. The
// runtime lane's `windowTarget` asks the same helper once its hunk lands (the engine agent's batch).
import { describe, it, expect, vi } from 'vitest'
import path from 'node:path'
import { translatePine, barsSignVersion, legacyBarsSignUnstated } from '../../ast/pine.js'

vi.setConfig({ testTimeout: 600000 })
vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '0')
const { runHarness, REPO } = await import('./harness')

const formulaOf = (src) => {
  const t = translatePine(src, { strict: true })
  expect(t.ok).toBe(true)
  return t.outputs[0].formula
}

describe('Q-HS2 — the bars sign by version, and the versionless-Pine ruling', () => {
  it('a versionless PINE source (declares `study(`) is v1: the negated, Pine sign', () => {
    expect(formulaOf('study("t")\nplot(highestbars(high, 5))\n')).toBe('-highestbars(high, 5)')
    expect(formulaOf('study("t")\nplot(lowestbars(low, 5))\n')).toBe('-lowestbars(low, 5)')
    expect(formulaOf('strategy("t")\nplot(highestbars(high, 5))\n')).toBe('-highestbars(high, 5)')
  })
  it('🔴 CONTROL: UCT\'s formula box (no `//@version`, no Pine declaration) is unchanged: the house column', () => {
    expect(formulaOf('plot(highestbars(high, 5))\n')).toBe('highestbars(high, 5)')
    expect(barsSignVersion('highestbars', null, false)).toBe(null)
  })
  it('the helper reads v1 only for the two bars names of a declared Pine source', () => {
    expect(barsSignVersion('highestbars', null, true)).toBe(1)
    expect(barsSignVersion('lowestbars', undefined, true)).toBe(1)
    expect(barsSignVersion('pivothigh', null, true)).toBe(null) // other bare names keep their own rules
    expect(barsSignVersion('highestbars', 3, true)).toBe(3)
    for (const v of [1, 2, 3, 4]) expect(legacyBarsSignUnstated('highestbars', v)).toBe(false)
  })
  it('v2 / v3 / v4 written with a version line: the same negated sign', () => {
    for (const v of [2, 3, 4]) expect(formulaOf(`//@version=${v}\nstudy("t")\nplot(highestbars(high, 5))\n`)).toBe('-highestbars(high, 5)')
  })
})

describe('Q-HS2 — graded against TradingView on every bar (production lane)', () => {
  for (const id of ['vw-hs2-v1-highestbars-spy-1d-2026-12-11', 'vw-hs2-v2-highestbars-spy-1d-2026-12-11',
    'vw-hs2-v3-highestbars-spy-1d-2026-11-16']) {
    it(`${id}: every plot MATCHes on every bar`, () => {
      const run = runHarness([path.join(REPO, 'tests/fixtures/vendor/harness', `${id}.json`)])
      expect(run.results.length).toBe(1)
      const r = run.results[0]
      expect(r.verdict, r.reason).toBe('MATCH')
      const plots = r.plots.filter((p) => /^(hb|lb)(5|20)$/.test(p.title))
      expect(plots.map((p) => p.title).sort()).toEqual(['hb20', 'hb5', 'lb20', 'lb5'])
      for (const p of plots) {
        expect(p.verdict, `${p.title}: ${p.reason}`).toBe('MATCH')
        expect(p.stats.valueMismatches, p.title).toBe(0)
        expect(p.stats.compared, p.title).toBeGreaterThan(8000)
      }
    })
  }
})
