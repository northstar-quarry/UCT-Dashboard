// SOURCE RAIL (2026-12-04): the range bar prepares a range before its click, by both doors, and the preparation is the
// render window's own extension. What the extension does on the real library: windowedChart.rangePrepared.test.js.
// Comments are stripped before matching (a sentence about a call is not the call).
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')
const src = strip(fs.readFileSync(path.resolve(process.cwd(), 'src/components/StockChart.jsx'), 'utf8').replace(/\r\n/g, '\n'))

describe('the range bar prepares its range before the click', () => {
  const at = src.indexOf('{RANGE_OPTS.map(([label, val], i) => (')
  const bar = src.slice(at, src.indexOf('</div>', at))
  it('the bar is found once', () => {
    expect(at).toBeGreaterThan(0)
    expect(src.indexOf('{RANGE_OPTS.map(([label, val], i) => (', at + 1)).toBe(-1)
  })
  it('a resting mouse arms the rest timer; leaving cancels it', () => {
    expect(bar).toMatch(/onPointerEnter=\{\(e\) => \{ if \(e\.pointerType === 'mouse'\) armRangeRest\(val\) \}\}/)
    expect(bar).toMatch(/onPointerLeave=\{cancelRangeRest\}/)
  })
  it('a primary press of any pointer prepares after its paint', () => {
    expect(bar).toMatch(/onPointerDown=\{\(e\) => \{ if \(e\.button === 0\) prepareRangeOnPress\(val\) \}\}/)
    expect(src).toMatch(/const prepareRangeOnPress = \(val\) => \{[^\n]*rangePressRef\.current = afterPaint\(\(\) => \{ rangePressRef\.current = null; prepareRange\(val\) \}\)/)
  })
  it('the click cancels what is still waiting and frames the range', () => {
    expect(bar).toMatch(/onClick=\{\(\) => \{ cancelRangeRest\(\); cancelRangePress\(\); applyRange\(val\) \}\}/)
  })
  it('the preparation is the window extension over rangeWindow, and nothing else', () => {
    const p = src.indexOf('const prepareRange = (val) => {')
    const body = src.slice(p, src.indexOf('\n  }\n', p))
    expect(body).toMatch(/const w = rangeWindow\(/)
    expect(body).toMatch(/if \(w\) chartRef\.current\.window\?\.ensureFrom\?\.\(w\.from, w\.span\)/)
    expect(body).not.toMatch(/setVisibleLogicalRange|fetch\(|startNavLoad|applyRange/)
  })
  it('control: the stripper leaves real code and drops a commented call', () => {
    expect(strip("a() // ensureFrom(\nb('http://x')")).toBe("a() \nb('http://x')")
  })
})
