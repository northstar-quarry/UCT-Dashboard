// @vitest-environment jsdom
// (owner 12-02) "when i use the mouse and scroll in and scroll out the bottom one moves and i want that locked so the most
// recent candle stays where it is unless i fully scroll back". The library keeps the right gap in BARS on a wheel zoom
// (rightBarStaysOnScroll), so the gap in PIXELS grows and shrinks with the bar width and the newest candle slides. This
// hook keeps the PIXEL gap through a wheel zoom; a pan (or a newest candle scrolled off the right) is left alone.
import { describe, it, expect, afterEach } from 'vitest'
import { keepNewestOnWheelZoom } from './wheelZoomKeepsNewest'

/** A fake chart whose wheel handler (on an inner element, as lightweight-charts mounts it) zooms like the library does
 *  with rightBarStaysOnScroll: the bar width scales, the right offset in bars is kept. */
function setup({ pos = 12, spacing = 10, minSpacing = 0.5, maxSpacing = 50 } = {}) {
  const container = document.createElement('div')
  const inner = document.createElement('div')
  container.appendChild(inner)
  document.body.appendChild(container)
  const st = { pos, spacing, scrolls: [] }
  const ts = {
    scrollPosition: () => st.pos,
    options: () => ({ barSpacing: st.spacing }),
    scrollToPosition: (p) => { st.scrolls.push(p); st.pos = p },
  }
  const chart = { timeScale: () => ts }
  inner.addEventListener('wheel', (e) => {
    if (e.deltaY) st.spacing = Math.min(maxSpacing, Math.max(minSpacing, st.spacing * (e.deltaY < 0 ? 1.1 : 1 / 1.1)))
    if (e.deltaX) st.pos += e.deltaX / 10
  }, { passive: false })
  const off = keepNewestOnWheelZoom(container, () => chart)
  const wheel = (o) => inner.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 0, deltaY: 0, ...o }))
  return { st, wheel, off, container }
}

afterEach(() => { document.body.innerHTML = '' })

describe('keepNewestOnWheelZoom', () => {
  it('zooming in and out keeps the newest candle the same number of PIXELS from the price axis', () => {
    const { st, wheel } = setup({ pos: 12, spacing: 10 })
    const centre = () => (st.pos + 0.5) * st.spacing          // the newest candle's centre, px in from the right edge
    const px0 = centre()                                     // 125 px
    wheel({ deltaY: -100 })                                  // zoom in
    expect(st.spacing).toBeCloseTo(11, 6)
    expect(centre()).toBeCloseTo(px0, 6)
    wheel({ deltaY: 100 }); wheel({ deltaY: 100 }); wheel({ deltaY: 100 })   // zoom out
    expect(centre()).toBeCloseTo(px0, 6)
  })

  it('CONTROL: without the hook the same zoom moves the newest candle (the library keeps BARS, not pixels)', () => {
    const { st, wheel, off } = setup({ pos: 12, spacing: 10 })
    off()
    wheel({ deltaY: -100 })
    expect(st.pos).toBe(12)
    expect(st.pos * st.spacing).not.toBeCloseTo(120, 3)
  })

  it('a pan is left alone: a sideways wheel, and a diagonal one, move the chart as the member asked', () => {
    const { st, wheel } = setup({ pos: 12, spacing: 10 })
    wheel({ deltaX: 50 })
    expect(st.scrolls).toEqual([])
    wheel({ deltaX: 30, deltaY: -100 })
    expect(st.scrolls).toEqual([])
  })

  it('scrolled back (the newest candle off the right edge): a zoom is not locked', () => {
    const { st, wheel } = setup({ pos: -40, spacing: 10 })
    wheel({ deltaY: -100 })
    expect(st.scrolls).toEqual([])
    expect(st.pos).toBe(-40)
  })

  it('a zoom the library clamps (already at the widest bars) changes nothing and writes nothing', () => {
    const { st, wheel } = setup({ pos: 12, spacing: 50, maxSpacing: 50 })
    wheel({ deltaY: -100 })
    expect(st.spacing).toBe(50)
    expect(st.scrolls).toEqual([])
  })

  it('a chart that is not there yet (mid-mount) or a library that throws does not break the wheel', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const off1 = keepNewestOnWheelZoom(container, () => null)
    expect(() => container.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -100 }))).not.toThrow()
    off1()
    const off2 = keepNewestOnWheelZoom(container, () => ({ timeScale: () => { throw new Error('gone') } }))
    expect(() => container.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -100 }))).not.toThrow()
    off2()
  })
})

describe('StockChart mounts it', () => {
  it('on every chart that zooms with the right bar held (not a fixed frame, not a static exhibit), on its own container', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    expect(src).toContain("import { keepNewestOnWheelZoom } from './chart/wheelZoomKeepsNewest'")
    const at = src.indexOf('return keepNewestOnWheelZoom(el, () => chartRef.current)')
    expect(at).toBeGreaterThan(0)
    const effect = src.slice(src.lastIndexOf('useEffect(() => {', at), src.indexOf('}, [', at) + 60)
    expect(effect).toContain('const el = containerRef.current')
    expect(effect).toMatch(/if \(!el \|\| !chartReady \|\| frozen \|\| exactDateRange\) return undefined/)
    expect(effect).toMatch(/\}, \[chartReady, frozen, exactDateRange\]\)/)
    // the library option it corrects for: a wheel zoom keeps the right BAR (exactDateRange is the one surface that does not)
    expect(src).toContain('rightBarStaysOnScroll: exactDateRange ? false : true')
  })
})
