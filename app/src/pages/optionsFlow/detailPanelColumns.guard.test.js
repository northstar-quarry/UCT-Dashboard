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

describe('the 2027-01-01 polish pass: one row, no drawing tools, a taller chart', () => {
  it('other flow is ONE row, not a wrapping grid', () => {
    expect(CODE).toContain('flexWrap:"nowrap", gap:4, overflowX:"auto"')
    expect(CODE).not.toContain('display:"flex", flexWrap:"wrap", gap:6 }}')
  })

  it('its cards cannot be squashed by nowrap', () => {
    // Without flexShrink:0 a nowrap row compresses every card until the
    // strike and premium are unreadable -- it does NOT overflow and scroll.
    expect(CODE).toContain('minWidth:104, flex:"1 0 auto", flexShrink:0')
  })

  it('the cap is what the panel width can actually hold, derived not typed', () => {
    // 868px usable (min(900,96vw) less its 32px padding). Recomputed from the
    // card's OWN minWidth and the row's OWN gap, so widening a card without
    // lowering the cap reds here instead of silently scrolling again.
    const m = CODE.match(/const OTHER_MAX = (\d+);/)
    expect(m).toBeTruthy()
    const cap = Number(m[1])
    const w = Number(CODE.match(/minWidth:(\d+), flex:"1 0 auto"/)[1])
    const gap = Number(CODE.match(/flexWrap:"nowrap", gap:(\d+)/)[1])
    expect(cap * w + (cap - 1) * gap).toBeLessThanOrEqual(868)
  })

  it('⛔⛔ the cards never drop below the 10px design-system type floor', () => {
    // This is the one that actually failed in CI. 9px text fit nine cards and
    // passed every other assertion in this file, then broke
    // flowPalette.tokens.test.js, which reads --text-xs from tokens.css. The
    // type floor sets the card width and the card width sets the cap, in that
    // order -- so pin it HERE too, where the cards are specified, rather than
    // relying on a rail in another file to catch it after the fact.
    const cardRegion = CODE.slice(
      CODE.indexOf('{otherClusters.map((cl,i)=>{'),
      CODE.indexOf('{otherHidden > 0 && ('))
    expect(cardRegion.length).toBeGreaterThan(200)
    const sizes = [...cardRegion.matchAll(/fontSize:\s*(\d+)(?![\d.])/g)].map(m => Number(m[1]))
    expect(sizes.length).toBeGreaterThan(0)
    expect(sizes.filter(n => n < 10)).toEqual([])
  })

  it('the cap is APPLIED, not just declared', () => {
    expect(CODE).toContain('otherAll.slice(0, OTHER_MAX)')
  })

  it('⛔ the row KEEPS overflowX -- a cap is not a substitute on a narrow window', () => {
    // At a 700px viewport only ~6 cards fit, so the scroll is still the thing
    // that keeps the 7th reachable. Dropping it because "it is capped now"
    // clips cards off the edge with no way to reach them.
    expect(CODE).toContain('overflowX:"auto"')
  })

  it('nothing the cap drops is hidden silently', () => {
    expect(CODE).toContain('const otherHidden = otherAll.length - otherClusters.length')
    expect(CODE).toContain('{otherHidden > 0 && (')
    expect(CODE).toContain('more contract')
  })

  it('the ADDING/EXITING OI strip is gone', () => {
    expect(CODE).not.toContain('const nonLive=chartData.filter(d=>!d.isLive)')
    expect(CODE).not.toContain('delta>0?"ADDING":"EXITING"')
  })

  it('both halves of the chart row grew together, so the row still lines up', () => {
    const n = CODE.split('flexDirection:"column", height:384 }}').length - 1
    expect(n).toBe(2)
    expect(CODE).not.toContain('flexDirection:"column", height:320 }}')
  })

  it('the panel carries the scoping hook the drawing-tool CSS needs', () => {
    expect(CODE).toContain('className="of-cdetail"')
  })
})

describe('the drawing-tool rule stays scoped and keeps its hook', () => {
  const CSS = fs.readFileSync(path.resolve(__dirname, '../OptionsFlow.desk.css'), 'utf8')

  it('hides the toolbar only inside the contract-detail panel', () => {
    expect(CSS).toContain('.of-cdetail [data-chrome="chart-tools"] { display: none !important; }')
  })

  it('⛔ it is NEVER unscoped -- every other StockChart host keeps its tools', () => {
    // Strip comments FIRST. The prose above the rule names the attribute too,
    // and a line-filter that only skips lines starting with * or /* reds on the
    // explanation instead of on an unscoped rule -- which is exactly what it
    // did on the first run, and is the difference between a guard that reads
    // CSS and one that reads a file that happens to contain CSS.
    const rules = CSS.replace(/\/\*[\s\S]*?\*\//g, '')
    const lines = rules.split('\n').filter(l => l.includes('data-chrome="chart-tools"'))
    expect(lines.length).toBeGreaterThan(0)
    for (const l of lines) expect(l).toContain('.of-cdetail')
  })

  it('control: the attribute it rides on is still ChartToolbar\'s own', () => {
    const TB = fs.readFileSync(path.resolve(__dirname, '../../components/chart/ChartToolbar.jsx'), 'utf8')
    expect(TB).toContain('data-chrome="chart-tools"')
  })
})
