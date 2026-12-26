import { describe, it, expect } from 'vitest'
import { buildLevelStrip, stripPosition, strikeCoverage } from './gexLevels'

const base = () => ({
  spot: 268.07,
  levels: {
    call_wall: { strike: 270, gex: 2.1e8, label: 'Ceiling', role: 'resistance' },
    put_wall: { strike: 265, gex: -3.8e8, label: 'Floor', role: 'support' },
    zero_gamma: { strike: 262.45, label: 'Flip Line', role: 'gamma_flip' },
  },
  strikes: [
    { strike: 280, gex: 9e8 }, { strike: 275, gex: 7e8 },
    { strike: 260, gex: -6e8 }, { strike: 272, gex: 1e8 },
    { strike: 270, gex: 2.1e8 },
  ],
})

describe('buildLevelStrip', () => {
  it('returns levels in price order with spot among them', () => {
    const s = buildLevelStrip(base())
    const strikes = s.map((x) => x.strike)
    expect(strikes).toEqual([...strikes].sort((a, b) => a - b))
    expect(s.find((x) => x.kind === 'spot').strike).toBe(268.07)
  })

  it('carries the classified levels with their own labels', () => {
    const names = buildLevelStrip(base()).map((x) => x.name)
    expect(names).toContain('Ceiling')
    expect(names).toContain('Floor')
    expect(names).toContain('Flip Line')
  })

  it('honours a role-specific label rather than hardcoding Ceiling', () => {
    const d = base()
    d.levels.call_wall.label = 'At Wall'
    d.levels.call_wall.role = 'wall'
    const lv = buildLevelStrip(d).find((x) => x.key === 'call_wall')
    expect(lv.name).toBe('At Wall')
    expect(lv.role).toBe('wall')
  })

  it('derives Large Gamma levels from the biggest strikes', () => {
    const names = buildLevelStrip(base()).map((x) => x.name)
    expect(names).toContain('Large Gamma 1')
    const lg1 = buildLevelStrip(base()).find((x) => x.name === 'Large Gamma 1')
    expect(lg1.strike).toBe(280)        // biggest |gex| not already a level
  })

  it('never duplicates a strike that is already a classified level', () => {
    // 270 is both the call wall and a top-gamma strike: it must appear once.
    const s = buildLevelStrip(base())
    expect(s.filter((x) => x.strike === 270).length).toBe(1)
    expect(s.find((x) => x.strike === 270).kind).toBe('classified')
  })

  it('drops a level sitting on top of spot rather than drawing two dots', () => {
    const d = base()
    d.levels.call_wall.strike = 268.1      // within the dedupe band of spot
    const s = buildLevelStrip(d)
    expect(s.filter((x) => Math.abs(x.strike - 268.07) < 0.2).length).toBe(1)
    expect(s.find((x) => Math.abs(x.strike - 268.07) < 0.2).kind).toBe('spot')
  })

  it('signs the distance from spot', () => {
    const s = buildLevelStrip(base())
    expect(s.find((x) => x.name === 'Ceiling').pctFromSpot).toBeGreaterThan(0)
    expect(s.find((x) => x.name === 'Floor').pctFromSpot).toBeLessThan(0)
  })

  it('respects maxGamma', () => {
    expect(buildLevelStrip(base(), { maxGamma: 0 })
      .filter((x) => x.kind === 'gamma').length).toBe(0)
    expect(buildLevelStrip(base(), { maxGamma: 2 })
      .filter((x) => x.kind === 'gamma').length).toBe(2)
  })

  // degenerate
  it('returns nothing without a spot', () => {
    expect(buildLevelStrip({ spot: 0, levels: {} })).toEqual([])
    expect(buildLevelStrip(null)).toEqual([])
    expect(buildLevelStrip({})).toEqual([])
  })

  it('survives missing levels and junk strikes', () => {
    const s = buildLevelStrip({ spot: 100, strikes: [{ strike: null, gex: 1 }, { strike: 110, gex: null }] })
    expect(s.length).toBeGreaterThanOrEqual(1)
    expect(s[0].kind).toBe('spot')
  })
})

describe('stripPosition', () => {
  it('puts the ends at 0 and 1 and clamps outside', () => {
    const lv = buildLevelStrip(base())
    expect(stripPosition(lv[0].strike, lv)).toBe(0)
    expect(stripPosition(lv[lv.length - 1].strike, lv)).toBe(1)
    expect(stripPosition(-999, lv)).toBe(0)
    expect(stripPosition(99999, lv)).toBe(1)
  })

  it('does not divide by zero when every level is the same price', () => {
    expect(stripPosition(5, [{ strike: 5 }, { strike: 5 }])).toBe(0.5)
    expect(stripPosition(5, [])).toBe(0)
  })
})

describe('strikeCoverage', () => {
  it('reports priced against total strikes', () => {
    const c = strikeCoverage({ strikes: [1, 2, 3], strikesUncomputable: [1] })
    expect(c).toEqual({ priced: 3, total: 4, pct: 0.75 })
  })

  it('is 100% when nothing was uncomputable', () => {
    expect(strikeCoverage({ strikes: [1, 2] }).pct).toBe(1)
  })

  it('is null rather than 0/0 on an empty chain', () => {
    expect(strikeCoverage({ strikes: [] })).toBe(null)
    expect(strikeCoverage(null)).toBe(null)
  })

  it('ignores the payload coveragePct, which means something else entirely', () => {
    // coveragePct is trade-aware ATTRIBUTION and is 0 in naive mode.
    const c = strikeCoverage({ strikes: [1, 2, 3, 4], strikesUncomputable: [], coveragePct: 0 })
    expect(c.pct).toBe(1)
  })
})
