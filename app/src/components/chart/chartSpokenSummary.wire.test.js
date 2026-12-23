// The chart's spoken summary is only as real as its mounts (lesson: built, tested green and unreachable). This rail
// reads the two host files and fails by name if either door is gone:
//   1. ChartPane mounts ChartSpokenSummary INSIDE the chart's named region, lazily, and pokes it on every range report
//      and every drawn-bar-count change (the two events that can change what is on screen);
//   2. the phone's symbol strip mounts the throttled scrub announcer on the same scrub store it prints.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'src')
const read = (p) => readFileSync(join(SRC, p), 'utf8')

describe('the spoken chart summary is wired', () => {
  const pane = read('components/chart/pane/ChartPane.jsx')

  it('ChartPane loads it lazily (never on a first open)', () => {
    expect(pane).toMatch(/const ChartSpokenSummary = lazy\(\(\) => import\('\.\.\/ChartSpokenSummary'\)\)/)
    expect(pane).not.toMatch(/^import ChartSpokenSummary/m)
  })

  it('ChartPane mounts it inside the chart region, with the range it reports and the drawn symbol', () => {
    const region = pane.indexOf('role="region"')
    const mount = pane.indexOf('<ChartSpokenSummary ')
    const chart = pane.indexOf('<StableStockChart', region)
    expect(region).toBeGreaterThan(0)
    expect(mount).toBeGreaterThan(region)
    expect(mount).toBeLessThan(chart)
    const tag = pane.slice(mount, pane.indexOf('/>', mount))
    for (const prop of ['apiRef={spokenRef}', 'rangeRef={viewRangeRef}', 'extRef={extOnRef}', 'sym={sym}', 'tf={effectiveTf}']) {
      expect(tag).toContain(prop)
    }
  })

  it('ChartPane pokes it on each range report and each drawn-bar-count change', () => {
    expect(pane).toMatch(/onTimeRangeChange=\{\(r, info\) => \{[^}]*spokenRef\.current\?\.poke\(\)/)
    expect(pane).toMatch(/onDrawnBarCount=\{\(n\) => \{[^}]*spokenRef\.current\?\.poke\(\)/)
  })

  it('the symbol strip speaks the scrub through the throttled announcer, on the store it prints', () => {
    const strip = read('pages/charts/mobile/MobileSymbolStrip.jsx')
    expect(strip).toMatch(/import ScrubAnnouncer from '\.\.\/\.\.\/\.\.\/components\/chart\/ScrubAnnouncer'/)
    expect(strip).toMatch(/<ScrubAnnouncer store=\{scrubStore\} \/>/)
    // the printed readout stays silent: the announcer is the only voice
    expect(strip).toMatch(/data-testid="scrub-quote"/)
    expect(strip).toMatch(/aria-live="off" data-testid="scrub-quote"/)
  })

  it('the voices are live regions without a status role: the chart pages own role="status" (one per screen)', () => {
    for (const f of ['components/chart/ChartSpokenSummary.jsx', 'components/chart/ScrubAnnouncer.jsx']) {
      const src = read(f)
      expect(src, f).toMatch(/aria-live="(polite|assertive)"/)
      expect(src, f).not.toMatch(/role="status"/)
    }
  })

  it('the summary reads the BarStore only, never a second bar cache (rails/writerCensus)', () => {
    const src = read('components/chart/ChartSpokenSummary.jsx')
    expect(src).not.toMatch(/barsMemCache|barsIDB|prefetchBars|barsPackClient/)
    expect(src).toMatch(/peekBars\(/)
  })
})
