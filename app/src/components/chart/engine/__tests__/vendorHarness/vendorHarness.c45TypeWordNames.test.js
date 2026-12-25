// app/src/components/chart/engine/__tests__/vendorHarness/vendorHarness.c45TypeWordNames.test.js
//
// ─── ⭐⭐ C45b — EIGHT MORE TYPE WORDS ARE ALSO VARIABLE NAMES, AS TRADINGVIEW COMPILES THEM ──────────────────────
//
// WITNESS: `vw-type-word-names-spy-1d-2026-10-02` (the probe `UCTPROBE_VW_TYPE_WORD_NAMES`, AMEX:SPY 1D, v6). Every
// row compiled and drew on TradingView: `float = close * 2`, `int = 3`, `bool = close > open`, `string = "x"`,
// `line = high - low`, `label = close - open`, `box = hl2`, `table = ohlc4`, each read back by a plot, beside the
// control `color = ...` (W01) already admitted and `color := color.new(color, 50)` (W10), where the NAMESPACE
// `color.new` / `color.t` is read on the same line as the variable. So the engine binds all eight as names
// (`pine.js::TYPE_WORDS_BINDABLE`), and a namespace call with the same head word stays the namespace (a dotted name
// lexes as one identifier).
// ⛔ A type word the capture does not show (`array`, `matrix`, `map`, `polyline`, `linefill`, `chart.point`) keeps
// refusing by name.
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import path from 'node:path'

import { gradeCapture, loadCapture, HARNESS_DIR } from './harness'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import { toProductBars } from './ourSide'
import * as registry from '../../nativeRegistry'

beforeAll(() => { vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1') })
afterAll(() => { vi.unstubAllEnvs() })

const T = 120000
const ID = 'vw-type-word-names-spy-1d-2026-10-02'
const capture = () => loadCapture(path.join(HARNESS_DIR, `${ID}.json`)).capture
let n = 0
const door = (source) => memberPaneDefinition({ source, id: `u_c45b_${n += 1}`, name: 'c45b' })
const v6 = (body) => `//@version=6\nindicator("c45b", overlay = false)\n${body}`

// W10 (`color := color.new(color, 50)` then `color.t(color)`) reads the COMPONENTS of a reassigned colour, a separate
// gap (`pine:colour-value`; the type word is not what stops it). The capture's validation refuses an edited source
// (its sha256 and receipt), so the type-word rows are compared here directly: the probe WITHOUT W10's lines is built by
// the member door and computed on the capture's own bars, and each of W01..W09 is held to TradingView's value on every
// bar both hold. (W00, `bar_index`, is the history-start control, graded by its own rails.)
function ourColumns(cap) {
  const lines = cap.source.text.split('\n')
  const at = lines.findIndex((l) => l.startsWith('// W10'))
  const text = lines.filter((l, i) => !(i >= at && i <= at + 2)).join('\n')
  const built = door(text)
  if (!built.ok) throw new Error(`refused: ${built.guard} ${built.reason}`)
  const def = built.definition
  const bars = toProductBars(cap)
  const cols = registry.computeFor(def, bars, undefined, { tf: 'D', newestBarIsForming: false, symbol: { ticker: 'SPY', exchange: 'AMEX' } })
  const byTitle = {}
  for (const p of def.plots || []) { const t = p && (p.title || p.name || p.label); if (t) byTitle[t] = cols[p.key] }
  if (!byTitle.W02_float_as_a_name) throw new Error(JSON.stringify((def.plots || []).slice(0, 3)).slice(0, 600))
  return { text, byTitle }
}

describe('C45b — the witness: every type-word row of the probe agrees with TradingView', () => {
  it('W01..W09 agree bar for bar (W02..W09 the type words as names, W01 `color.r(color)` the namespace beside the name)', () => {
    const cap = capture()
    const { text, byTitle } = ourColumns(cap)
    expect(text).not.toContain('W10')
    const at = new Map(cap.bars.rows.map((r, i) => [r[0], i]))
    const fields = cap.plotValues.fields
    const titleOf = Object.fromEntries(cap.study.plots.map((p) => [p.id, p.title]))
    const words = []
    for (let f = 1; f < fields.length; f += 1) {
      const title = titleOf[fields[f]]
      if (!/^W0[1-9]_/.test(title)) continue
      const col = byTitle[title]
      expect(col, title).toBeTruthy()
      let compared = 0
      for (const row of cap.plotValues.rows) {
        const i = at.get(row[0])
        const want = row[f]
        if (i === undefined || want === null || want === undefined) continue
        const got = col[i]
        if (!Number.isFinite(got)) continue
        expect(Math.abs(got - want), `${title} @${row[0]}`).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(want)))
        compared += 1
      }
      expect(compared, title).toBeGreaterThan(1500)
      words.push(title)
    }
    expect(words).toHaveLength(9)
  }, T)

  it('CONTROL: the whole probe, W10 included, is refused on W10 alone (`pine:colour-value`, a reassigned colour\'s components)', () => {
    const g = gradeCapture(capture())
    expect(g.verdict.verdict).toBe('INCONCLUSIVE')
    expect(g.verdict.reason).toMatch(/pine:colour-value/)
    expect(g.verdict.reason).toMatch(/color\.t/)
  }, T)
})

describe('C45b — hand-unrolled, one word at a time', () => {
  it.each(['float', 'int', 'bool', 'string', 'line', 'label', 'box', 'table'])('`%s = …` binds a variable the door builds', (word) => {
    const r = door(v6(`${word} = close\nplot(${word} == close ? 1 : 0, "same")\n`))
    expect(r.ok, `${word}: ${r.reason || ''}`).toBe(true)
  })

  it.each([
    ['color color', 'color color = close > open ? color.red : color.green\nplot(close, color = color)'],
    ['a written one', 'color color = na\nif close > open\n    color := color.red\nplot(close, color = color)'],
    ['var', 'var color color = color.red\nif close > open\n    color := color.green\nplot(close, color = color)'],
    ['float float', 'float float = close * 2\nplot(float)'],
    ['in a function', 'f(x) =>\n    color color = x ? color.red : color.blue\n    color\nplot(close, color = f(close > open))'],
  ])('⭐ engine 135: one that follows its type is the name too, in the run as well (%s)', (_n, body) => {
    expect(door(v6(`${body}\n`)).ok).toBe(true)
    const r = buildRuntimeIr(v6(`${body}\n`), { pane: true })
    expect(r.ok, r.ok ? '' : r.refusal.message).toBe(true)
  })

  it('W01: `color.r(color)` with `color` bound reads the namespace function of the variable', () => {
    const r = door(v6('color = close > open ? color.green : color.red\nplot(color.r(color), "r")\n'))
    expect(r.ok, r.reason || '').toBe(true)
  })

  it('the namespace with the same head word is still the namespace: `box = hl2` beside `box.new(...)`', () => {
    const r = door(v6('box = hl2\nif barstate.islast\n    box.new(bar_index - 1, high, bar_index, low)\nplot(box, "box")\n'))
    expect(r.ok, r.reason || '').toBe(true)
  })

  it.each(['array', 'polyline', 'linefill'])('CONTROL: `%s = close`, a type word no capture and no published script shows as a name, is refused by name', (word) => {
    const r = door(v6(`${word} = close\nplot(${word}, "x")\n`))
    expect(r.ok, word).toBe(false)
  })
})
