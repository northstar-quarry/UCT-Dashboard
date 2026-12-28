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
  // (2026-12-26) the press's OWN frame: the window extension its setVisibleLogicalRange would make (the facade's
  // ensureFrom(from, to - from)), and that frame's conflated rows and items (chart/prepareFrame.js)
  it('the preparation is the press frame: its window extension and its conflation, and nothing else', () => {
    const p = src.indexOf('const prepareRange = (val) => {')
    const body = src.slice(p, src.indexOf('\n  }\n', p))
    expect(body).toMatch(/const f = rangeFrameFor\(val\)/)
    expect(body).toMatch(/chartRef\.current\.window\?\.ensureFrom\?\.\(f\.from, f\.to - f\.from\)\n\s*prepareFrameConflation\(chartRef\.current, f\.from, f\.to\)/)
    expect(body).not.toMatch(/setVisibleLogicalRange|fetch\(|startNavLoad|applyRange/)
  })
  // (2026-12-26) Origin's preparation is the window Origin's press frames: the first bar at the centre at the view's width W
  // (both read W the same way). On the real library the prepared press hands it nothing: windowedChart.rangePrepared R4.
  it('Origin prepares the frame its press draws: the first bar, half a view to its left, at the same width', () => {
    const p = src.indexOf('const prepareOriginRange = () => {')
    const prep = src.slice(p, src.indexOf('\n  }\n', p))
    const c = src.indexOf('const centerFirstBar = (at = null) => {')
    const press = src.slice(c, src.indexOf('\n  }\n', c))
    const W = /const W = \(cur && Number\.isFinite\(cur\.from\) && Number\.isFinite\(cur\.to\) && cur\.to > cur\.from\) \? \(cur\.to - cur\.from\) : 200/
    expect(prep).toMatch(W)
    expect(press).toMatch(W)
    // (2026-12-28) ON PURPOSE: the press MOVES the window to the first bar (placeWindowFor, before it sets the range), so the pointer
    // widens nothing for it; with the switch `place` off both are as they were. 3M to 5Y above still widen, at the pointer and in the press.
    expect(prep).toMatch(/if \(!rangeOn\('place'\)\) chartRef\.current\.window\?\.ensureFrom\?\.\(-W \/ 2, W\)/)
    expect(press).toMatch(/placeWindowFor\(chartRef\.current, i - W \/ 2, i \+ W \/ 2\)\n\s*setRangeNow\(ts, /)
    expect(press).toMatch(/setRangeNow\(ts, \{ from: i - W \/ 2, to: i \+ W \/ 2 \}\)/)   // (#6581: applied in the call, StockChart setRangeNow)
    expect(prep).not.toMatch(/setVisibleLogicalRange|startNavLoad|applyRange/)
  })
  it('the press frames with the same routine the preparation prepared', () => {
    const p = src.indexOf('const applyRange = (val, fromPending = false) => {')
    const body = src.slice(p, src.indexOf('\n  }\n', p))
    expect(body).toMatch(/const _f = rangeFrameFor\(val, _bars\)/)
    expect(body).toMatch(/const \{ from, to \} = _f\n\s*(?:[^\n]*\n\s*){0,4}setRangeNow\(ts, \{ from, to \}\)/)
    expect(body).not.toMatch(/rangeFrame\(\{/)
    // (2026-12-28) back from Origin the window is moved, never widened: asked after the view is read, right before the range is set
    expect(body).toMatch(/view: ts\.getVisibleLogicalRange\(\)[^\n]*\n\s*placeWindowFor\(chartRef\.current, from, to\)[^\n]*\n\s*setRangeNow\(ts, \{ from, to \}\)/)
    const h = src.indexOf('const rangeFrameFor = (val, _bars = __heavy.committed.filteredBars) => {')
    expect(h).toBeGreaterThan(0)
    expect(src.slice(h, src.indexOf('\n  }\n', h))).toMatch(/return rangeFrame\(\{ lastIdx, windowBars, plotWidthPx: plotWidthOf\(chartRef\.current, containerRef\.current\),/)
  })
  it('control: the stripper leaves real code and drops a commented call', () => {
    expect(strip("a() // ensureFrom(\nb('http://x')")).toBe("a() \nb('http://x')")
  })
})
