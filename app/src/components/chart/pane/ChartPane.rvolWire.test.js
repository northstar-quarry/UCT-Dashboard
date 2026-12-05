// ⛔ The WIRE for the chart header's RVOL (approach B): `resolveHeaderField('rvol')` reads the
// chart symbol's OWN curve only if ChartPane (a) asks the endpoint for that symbol — ONE
// request per symbol change, never per tick — and (b) hands the symbol to the resolver.
// headerFields.test.js proves the resolver; this proves the pane feeds it. Comments are
// stripped so prose cannot satisfy it.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The header stats moved, unchanged, into useHeaderStatItems.js (2026-12-05: Multi chart cells share them); ChartPane
// hands it the symbol. The wire is read where it now lives.
const read = (f) => readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), f), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
const src = read('useHeaderStatItems.js')
const pane = read('ChartPane.jsx')

describe('ChartPane RVOL wiring', () => {
  it("asks for the chart symbol's curve, keyed by that symbol only", () => {
    expect(src).toMatch(/useVolumeCurve\(wantsCurve, wantsCurve \? \[sym\] : \[\]\)/)
  })
  it('ChartPane hands the hook its own symbol', () => {
    expect(pane).toMatch(/useHeaderStatItems\(\{\s*sym, cs: chartCs, enabled: infoGate,/)
  })
  it('passes the symbol and the curve to the header resolver', () => {
    expect(src).toMatch(/const ctx = \{[^}]*\bvolCurve, sym \}/)
  })
})
