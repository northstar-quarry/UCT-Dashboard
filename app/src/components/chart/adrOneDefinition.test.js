// ─── ⭐ ONE ADR % ON THE CHART SIDE (owner ruling 2026-11-30) ───────────────────────────────────────────────────────────
//
// UCT's one ADR % is the CLASSIC 100 * (sma(high / low, 20) - 1). `tests/test_adr_one_definition.py` holds the twin,
// the Screener's nightly column, the starter's server lane and the independent reference to it; this file holds every
// member-facing ADR the BROWSER computes to that same reference, on the same real NVDA bars:
//   * the native "ADR %" study (`technicalStudies.adrPercent`, registered as `adrPercent`, default length 20);
//   * the Terminal Size panel's ADR stop (`sizeMath.adrFromBars`, `ADR_BARS`);
//   * the starter "Average Daily Range %" (L17) on the chart's own lane (`computeHeadless`).
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import HOUSE from './house/houseIndicators.json'
import { adrPercent } from './technicalStudies'
import { computeHeadless } from './engine/headlessCompute'
import { ADR_BARS, adrFromBars } from '../../pages/terminal/panels/sizeMath'
import * as registry from './engine/nativeRegistry'

const REPO = path.resolve(process.cwd(), '..')
const REAL = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/house/starter_real_bars.json'), 'utf8'))
const REF = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/house/starter_reference_values.json'), 'utf8'))
const NV = REAL.bars.NVDA
const WANT = REF.values.average_daily_range.adr          // the last REF.tail bars, from the ruling's own words
const N = 20
const close = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b))

describe('one ADR %: every member-facing producer on the chart side is the classic 20-bar number', () => {
  it('the reference itself is the classic formula (so agreeing with it means agreeing with the ruling)', () => {
    const w = NV.slice(-N)
    const classic = (w.reduce((s, b) => s + b.h / b.l, 0) / N - 1) * 100
    expect(close(WANT[WANT.length - 1], classic)).toBe(true)
  })

  it('the native "ADR %" study defaults to 20 bars and agrees with the reference bar by bar', () => {
    const def = registry.getDefinition('adrPercent')
    expect(def.inputs.find((i) => i.key === 'period').default).toBe(N)
    const got = adrPercent(NV).slice(-REF.tail)
    expect(adrPercent(NV)).toEqual(adrPercent(NV, N))
    let compared = 0
    got.forEach((v, i) => {
      if (WANT[i] == null) return
      expect(close(v, WANT[i]), `bar ${i}: ${v} vs ${WANT[i]}`).toBe(true)
      compared += 1
    })
    expect(compared).toBeGreaterThan(150)
  })

  it('the Terminal Size panel reads 20 completed bars and lands on the same number', () => {
    expect(ADR_BARS).toBe(N)
    const r = adrFromBars({ bars: NV })
    expect(r.n).toBe(N)
    expect(close(r.adrPct, WANT[WANT.length - 1])).toBe(true)
  })

  it("the starter L17, on the chart's own lane, is the same number on every bar", () => {
    const item = HOUSE.indicators.find((i) => i.slug === 'average_daily_range')
    const def = item.definition
    const out = computeHeadless({ ...def, plots: def.plots.map((p) => ({ ...p, hidden: false })) }, NV, { tf: 'D' })
    expect(out.refusal).toBeUndefined()
    const got = out.outputs.find((o) => o.key === 'adr').values.slice(-REF.tail)
    let compared = 0
    got.forEach((v, i) => {
      if (WANT[i] == null) return
      expect(close(v, WANT[i]), `bar ${i}: ${v} vs ${WANT[i]}`).toBe(true)
      compared += 1
    })
    expect(compared).toBeGreaterThan(150)
  })
})
