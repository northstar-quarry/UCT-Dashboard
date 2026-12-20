// The "open on charts" link contract — ONE spelling, both ends.
//
// The rail that matters: the builder and the reader are inverses. A
// hand-typed `?sym=` on the link side and a hand-typed `p.get('symbol')` on
// the workspace side agree the day they're written and silently stop later —
// the second-authority defect this repo pays for most often.
import { describe, it, expect } from 'vitest'
import {
  chartsLinkPath, chartsLinkUrl, readChartsLink, stripChartsLink, CHARTS_PATH,
} from './chartDeepLink'

describe('chart deep link', () => {
  it('builder and reader are inverses', () => {
    for (const args of [
      { symbol: 'AMD', tf: '15' },
      { symbol: 'brk.b', tf: 'D' },
      { symbol: 'NVDA' },
    ]) {
      const path = chartsLinkPath(args)
      const search = path.slice(path.indexOf('?'))
      expect(readChartsLink(search)).toEqual({
        symbol: args.symbol.toUpperCase(),
        tf: args.tf ?? null,
      })
    }
  })

  it('nothing to apply → null, so the workspace can skip the whole path', () => {
    expect(readChartsLink('')).toBeNull()
    expect(readChartsLink('?foo=1')).toBeNull()
    expect(chartsLinkPath({})).toBe(CHARTS_PATH)
    expect(chartsLinkPath()).toBe(CHARTS_PATH)
  })

  it('stripping removes ONLY the instruction, preserving other params', () => {
    expect(stripChartsLink('?sym=AMD&tf=15')).toBe('')
    expect(stripChartsLink('?gridspike=4&sym=AMD')).toBe('?gridspike=4')
    // Idempotent: applying an already-stripped search is a no-op.
    expect(stripChartsLink(stripChartsLink('?sym=AMD&tf=15'))).toBe('')
  })

  it('X1: the alert rides the link, both ways, and is stripped with the rest', () => {
    const path = chartsLinkPath({ symbol: 'nvda', tf: 'D', alert: 'a1b2-c3' })
    expect(path).toBe('/charts?sym=NVDA&tf=D&alert=a1b2-c3')
    expect(readChartsLink(path.slice(path.indexOf('?')))).toEqual({ symbol: 'NVDA', tf: 'D', alert: 'a1b2-c3' })
    expect(readChartsLink('?alert=a1')).toEqual({ symbol: null, tf: null, alert: 'a1' })
    expect(stripChartsLink('?sym=NVDA&alert=a1&keep=1')).toBe('?keep=1')
  })

  it('X1: an alert id that is not an id is never handed on', () => {
    expect(readChartsLink('?sym=NVDA&alert=%3Cscript%3E')).toEqual({ symbol: 'NVDA', tf: null })
  })

  it('X7: the contract spelling `symbol=` opens the chart too, and is stripped', () => {
    expect(readChartsLink('?symbol=nvda&tf=D')).toEqual({ symbol: 'NVDA', tf: 'D' })
    // `sym=` wins when both are present (it is what every link here writes)
    expect(readChartsLink('?symbol=AAPL&sym=NVDA')).toEqual({ symbol: 'NVDA', tf: null })
    expect(stripChartsLink('?symbol=NVDA&x=1')).toBe('?x=1')
  })

  it('the absolute URL is the path on this origin', () => {
    expect(chartsLinkUrl({ symbol: 'AMD', tf: '15' }))
      .toBe(`${window.location.origin}/charts?sym=AMD&tf=15`)
  })
})

// X7 (2026-12-20): `sheet=<tracingId>` opens the chart on that tracing sheet.
describe('X7: a tracing sheet in the link', () => {
  it('round-trips, is stripped with the rest, and refuses a hostile id', async () => {
    const m = await import('./chartDeepLink')
    expect(m.CHART_SHEET_PARAM).toBe('sheet')
    expect(m.chartsLinkPath({ symbol: 'NVDA', sheet: 't-1' })).toBe('/charts?sym=NVDA&sheet=t-1')
    expect(m.readChartsLink('?sheet=t-1')).toEqual({ symbol: null, tf: null, sheet: 't-1' })
    expect(m.readChartsLink('?sym=NVDA&sheet=%3Cx%3E')).toEqual({ symbol: 'NVDA', tf: null })
    expect(m.stripChartsLink('?sheet=t-1&keep=1')).toBe('?keep=1')
  })
})
