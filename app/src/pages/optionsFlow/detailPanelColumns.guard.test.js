/**
 * CONTRACT-DETAIL PANEL COLUMN GUARD (2027-01-01).
 *
 * Structural, like wiring.guard.test.js beside it, and for the same reason:
 * OptionsFlow.jsx is partner-owned, ~9k lines, edited concurrently, and a
 * stale-buffer whole-file save drops an additive change without breaking the
 * page. That is the class wiring.guard exists for, and it is why the file this
 * one replaces (explainMount.guard.test.js) existed too.
 *
 * It pins what Ravi asked for on 2027-01-01, reviewing the panel that opens
 * when you click a print: "No need for the color and explain columns. IV column
 * is missing. DTE is missing as well. I like the other flow but we don't need
 * to expand on those. Make it less cluttered."
 *
 * ⛔ The IV cell must keep its LIVE-QUOTE FALLBACK. flow.db wrote
 * ImpliedVolatility='0' for every Massive-era row, and the write-time solve
 * (PR #7118) is inert until flow-worker is hand-deployed, so a cell reading
 * tr.IV alone renders a wall of dashes -- the exact clutter this change removes.
 * Deleting the fallback is silent: the column still renders, just empty.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const CODE = fs.readFileSync(path.resolve(__dirname, '../OptionsFlow.jsx'), 'utf8')

// The prints table's row map is the only strikeTrades.map in the file.
const ROW_ANCHOR = '{strikeTrades.map((tr,i)=>('
function rowRegion() {
  const a = CODE.indexOf(ROW_ANCHOR)
  const b = CODE.indexOf('</tbody>', a)
  return a >= 0 && b > a ? CODE.slice(a, b) : ''
}

describe('the contract-detail prints table carries the columns Ravi asked for', () => {
  it('control: the row map still exists exactly once, so this guard can see its region', () => {
    expect(CODE.split(ROW_ANCHOR).length - 1).toBe(1)
    expect(rowRegion().length).toBeGreaterThan(200)
  })

  it('the header is exactly the nine columns, in order', () => {
    expect(CODE).toContain('["Day","Time","Type","Side","Vol","OI","IV","Premium","Price"]')
  })

  it('Color is gone from the row -- no Co tag cell survives', () => {
    expect(rowRegion()).not.toContain('tr.Co')
  })

  it('Explain is gone, from the row AND from the whole file', () => {
    expect(rowRegion()).not.toContain('of-explain')
    expect(CODE).not.toContain('of-explain')
    expect(CODE).not.toContain('FlowExplainButton')
  })

  it('IV is rendered from the print, through ivCell', () => {
    expect(rowRegion()).toContain('ivCell(tr.IV)')
  })

  it('ivCell falls back to the live contract IV, so the column is not empty pre-deploy', () => {
    const i = CODE.indexOf('const ivCell =')
    expect(i).toBeGreaterThan(-1)
    const body = CODE.slice(i, i + 260)
    expect(body).toContain('_liveIV')
    expect(CODE).toContain('const _liveIV = px?.iv || 0')
  })

  it('ivCell reads a fraction and a percent as the same number', () => {
    // flow.db stores 0.45; Schwab sends 45.2. Both must render "45".
    const i = CODE.indexOf('const ivCell =')
    expect(CODE.slice(i, i + 260)).toMatch(/n\s*>\s*3\s*\?\s*n\s*:\s*n\s*\*\s*100/)
  })

  it('DTE is in the header strip, where a per-contract constant belongs', () => {
    expect(CODE).toContain('{_dte}d')
    expect(CODE).toContain('const _dte = Math.max(0, _explainComputeDTE(_explainParseExpiry(exp)))')
  })
})

describe('other flow keeps its cards and loses its per-print expansion', () => {
  it('the expansion table is gone', () => {
    expect(CODE).not.toContain('["Exp","Strike","C/P","Type","Side","Color","Vol","Premium"]')
  })

  it('its guard no longer admits otherTrades, which would render a header over nothing', () => {
    expect(CODE).toContain('if (otherClusters.length===0) return null;')
    expect(CODE).not.toContain('otherClusters.length===0 && otherTrades.length===0')
  })

  it('the cards themselves survive', () => {
    expect(CODE).toContain('Other Flow for {sym}')
    expect(CODE).toContain('{otherClusters.map((cl,i)=>{')
  })
})
