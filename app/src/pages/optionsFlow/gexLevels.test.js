import { describe, it, expect } from 'vitest'
import { buildLevelStrip, stripPosition, strikeCoverage, tradeLevels,
         nextLevelAbove, nextLevelBelow, peakGex, levelTone, wallsAdjacent,
         gammaBehaviour, gammaRole, flipMargin, AT_FLIP_PCT } from './gexLevels'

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


// ── The AMZN 2026-12-26 reading, as it actually came off the tab ──────────
// Spot 273.90 with a $208.5M call wall at 275 and a $48.1M put wall at 270:
// the case that exposed three separate faults in the chart and the summary.
// Kept as real numbers so a regression reads as the screen the member saw.
const amzn = () => ({
  spot: 273.90,
  levels: {
    call_wall:  { strike: 275, gex: 2.085e8, label: 'Ceiling', role: 'resistance' },
    put_wall:   { strike: 270, gex: -4.81e7, label: 'Floor',   role: 'support' },
    zero_gamma: { strike: 259.10, label: 'Gamma Flip', role: 'gamma_flip' },
  },
  strikes: [
    { strike: 250, gex: 2.5e7 }, { strike: 255, gex: 1.3e7 },
    { strike: 260, gex: 1.6e7 }, { strike: 265, gex: 2.9e7 },
    { strike: 267.5, gex: 4e6 }, { strike: 270, gex: 7.3e7 },
    { strike: 272.5, gex: -3.3e7 }, { strike: 275, gex: 1.93e8 },
    { strike: 277.5, gex: 2.6e7 }, { strike: 280, gex: 1.164e8 },
    { strike: 285, gex: 8.4e7 }, { strike: 290, gex: 7.4e7 },
    { strike: 295, gex: 6.3e7 }, { strike: 300, gex: 8.32e7 },
  ],
})

describe('shared readers', () => {
  it('tradeLevels drops the spot marker and keeps every real level', () => {
    const strip = buildLevelStrip(amzn())
    expect(strip.some((l) => l.kind === 'spot')).toBe(true)
    expect(tradeLevels(strip).some((l) => l.kind === 'spot')).toBe(false)
    expect(tradeLevels(strip).length).toBe(strip.length - 1)
  })

  it('finds the nearest level each way from a price', () => {
    const strip = buildLevelStrip(amzn())
    expect(nextLevelAbove(strip, 273.90).strike).toBe(275)
    expect(nextLevelBelow(strip, 273.90).strike).toBe(270)
    expect(nextLevelAbove(strip, 10000)).toBe(null)
    expect(nextLevelBelow(strip, 0)).toBe(null)
  })

  it('peakGex is the largest magnitude and never zero', () => {
    expect(peakGex(buildLevelStrip(amzn()))).toBe(2.085e8)
    expect(peakGex([])).toBe(1)
  })

  it('levelTone gives one key per kind so card and chart cannot drift', () => {
    const strip = buildLevelStrip(amzn())
    expect(levelTone(strip.find((l) => l.kind === 'spot'))).toBe('spot')
    expect(levelTone(strip.find((l) => l.name === 'Ceiling'))).toBe('resistance')
    expect(levelTone(strip.find((l) => l.name === 'Floor'))).toBe('support')
    expect(levelTone(strip.find((l) => l.kind === 'gamma'))).toBe('gamma')
    // No role and no kind: fall back to which side of spot it sits on.
    expect(levelTone({ pctFromSpot: 2 })).toBe('resistance')
    expect(levelTone({ pctFromSpot: -2 })).toBe('support')
  })

  it('wallsAdjacent asks what sits between, not how far apart', () => {
    const d = amzn()
    expect(wallsAdjacent(d, 270, 275)).toBe(false)   // 272.5 is in the way
    expect(wallsAdjacent(d, 272.5, 275)).toBe(true)  // nothing between
    expect(wallsAdjacent(d, 275, 272.5)).toBe(true)  // order must not matter
    expect(wallsAdjacent(d, 275, 275)).toBe(true)    // one strike is one level
    expect(wallsAdjacent(d, 250, 300)).toBe(false)
    expect(wallsAdjacent({ strikes: [] }, 1, 2)).toBe(false)
    expect(wallsAdjacent(d, null, 275)).toBe(false)
  })
})

describe('AMZN 2026-12-26 regressions', () => {
  it('a $5 gap on a $274 stock is TWO levels, not a pin', () => {
    // The old test was `wallSpread <= Math.max(spot*0.003, 5)`. The $5 floor
    // swallowed a 1.8% spread, the summary called it a pin, and then had to
    // invent a price for it: round((270+275)/2) = $273, announced as "the pin
    // strike this week" with a short straddle on it — while the Dec-28 book at
    // 273 was the most NEGATIVE cell in the chain.
    const d = amzn()
    const wallSpread = Math.abs(275 - 270)
    expect(wallsAdjacent(d, 270, 275)).toBe(false)
    expect(wallSpread <= Math.max(d.spot * 0.003, 5)).toBe(true)   // the old rule, kept to show the trap
  })

  it('the nearest level above spot is the ceiling, so "clear air" cannot miss it', () => {
    // The summary printed "Thin resistance above $274. Swing target $275 this
    // week." because its blocker scan excluded the call wall by construction
    // and only looked strictly BELOW it. The strip carries the wall itself.
    const strip = buildLevelStrip(amzn())
    const above = nextLevelAbove(strip, 273.90)
    expect(above.strike).toBe(275)
    expect(above.name).toBe('Ceiling')
    expect((above.strike - 273.90) / 273.90).toBeLessThan(0.015)   // 0.4% away: not thin
  })

  it('every charted level carries the card number, never a per-side one', () => {
    // The chart ranked on bestGex = max(callGex, |putGex|), so $280 drew
    // $127.7M while the header card showed its NET $116.4M.
    const strip = buildLevelStrip(amzn())
    const lg = strip.find((l) => l.strike === 280)
    expect(lg.kind).toBe('gamma')
    expect(lg.gex).toBe(1.164e8)
    expect(lg.name).toBe('Large Gamma 1')
  })

  it('derived levels claim a size and no direction', () => {
    // "Cushion" asserted SUPPORT below spot from a number that could come off
    // the call side. Large Gamma N says how big, not which way.
    const below = buildLevelStrip(amzn()).filter((l) => l.kind === 'gamma' && l.strike < 273.90)
    expect(below.every((l) => /^Large Gamma \d$/.test(l.name))).toBe(true)
  })

  it('the level below the flip is the flip itself, so nothing offers a dip-buy under it', () => {
    const strip = buildLevelStrip(amzn())
    const below = nextLevelBelow(strip, 265)
    expect(below.key).toBe('zero_gamma')
    expect(below.strike).toBeCloseTo(259.10, 2)
  })
})


// ── The TSLA 2026-12-27 reading: a range that is NOT tradeable as one ─────
// Spot 392.15 with walls at 390/400 and the danger line at 398.67 BETWEEN
// them. Total GEX is +$339.5M, yet spot sits BELOW the flip, so the safety
// net is off and dealers amplify. Widening the range test to `sp*0.05` was
// tuned on AMZN, where spot was ABOVE the flip; on TSLA alone it turned a
// short-gamma name into "sell weekly premium — iron condor".
const tsla = () => ({
  spot: 392.15,
  totalGex: 3.395e8,
  zeroGamma: 398.67,
  levels: {
    call_wall:  { strike: 400, gex: 1.729e8, label: 'Ceiling',     role: 'resistance' },
    put_wall:   { strike: 390, gex: -7.39e7, label: 'Floor',       role: 'support' },
    zero_gamma: { strike: 398.67, label: 'Danger Line',            role: 'danger' },
  },
  strikes: [
    { strike: 380, gex: -1.44e7 }, { strike: 385, gex: -6.0e6 },
    { strike: 388, gex: -3.3e6 },  { strike: 390, gex: -1.71e7 },
    { strike: 392.5, gex: 2e6 },   { strike: 395, gex: 4.34e7 },
    { strike: 397.5, gex: 2.0e7 }, { strike: 400, gex: 1.102e8 },
    { strike: 405, gex: 2.46e7 },  { strike: 410, gex: 3.1e7 },
    { strike: 420, gex: 3.99e7 },  { strike: 450, gex: 3.58e7 },
  ],
})

// Mirrors the page's branch test so the rule is checked without rendering.
const classify = (d, cw, pw) => {
  const sp = d.spot
  const lo = Math.min(cw, pw), hi = Math.max(cw, pw)
  const spotBetweenWalls = cw === pw || (sp >= lo && sp <= hi)
  const wallSpread = Math.abs(cw - pw)
  const isPositive = d.totalGex > 0 && (!d.zeroGamma || sp >= d.zeroGamma)
  const pinSetup = cw === pw || (spotBetweenWalls && wallsAdjacent(d, cw, pw))
  const squeezeSetup = !pinSetup && spotBetweenWalls
                       && wallSpread <= sp * 0.05 && isPositive
  return { isPositive, pinSetup, squeezeSetup }
}

describe('TSLA 2026-12-27: a range needs the safety net on', () => {
  it('positive total GEX is NOT enough — spot below the flip means no safety net', () => {
    const d = tsla()
    expect(d.totalGex).toBeGreaterThan(0)
    expect(d.spot).toBeLessThan(d.zeroGamma)
    expect(classify(d, 400, 390).isPositive).toBe(false)
  })

  it('a short-gamma name does NOT become a range, however close the walls', () => {
    const d = tsla()
    const c = classify(d, 400, 390)
    expect(c.pinSetup).toBe(false)
    expect(Math.abs(400 - 390) <= d.spot * 0.05).toBe(true)   // width alone would qualify
    expect(c.squeezeSetup).toBe(false)                        // the safety net vetoes it
  })

  it('the danger line sits INSIDE the walls, which is why the box does not hold', () => {
    const strip = buildLevelStrip(tsla())
    const flip = strip.find((l) => l.key === 'zero_gamma')
    expect(flip.strike).toBeGreaterThan(390)
    expect(flip.strike).toBeLessThan(400)
  })

  it('the nearest level above spot is the $395 build, not the $400 ceiling', () => {
    // The page reports ~$101.7M between spot and the ceiling. Clear air must
    // not be claimed just because the ceiling is 2% off.
    const above = nextLevelAbove(buildLevelStrip(tsla()), 392.15)
    expect(above.strike).toBe(395)
    expect((above.strike - 392.15) / 392.15).toBeLessThan(0.015)
  })

  it('AMZN still routes to the range branch: same width, safety net ON', () => {
    const d = { ...amzn(), totalGex: 7.125e8, zeroGamma: 259.10 }
    const c = classify(d, 275, 270)
    expect(c.isPositive).toBe(true)        // spot 273.90 is ABOVE the flip
    expect(c.pinSetup).toBe(false)
    expect(c.squeezeSetup).toBe(true)
  })
})

describe('a derived gamma level says WHICH WAY it acts, not just how big', () => {
  // SPY 2026-12-27, read off the live panel. Every Large Gamma level on AMZN,
  // TSLA and SPY happened to be POSITIVE, which is exactly why the chart could
  // strip the sign for two days and look right on three tickers.
  const spy = () => ({
    spot: 740.23,
    levels: {
      call_wall: { strike: 745, gex: 1.61e9, label: 'Ceiling', role: 'resistance' },
      put_wall: { strike: 730, gex: -4.305e8, label: 'Floor', role: 'support' },
      zero_gamma: { strike: 739.03, label: 'Flip Line', role: 'gamma_flip' },
    },
    strikes: [
      { strike: 750, gex: 5.641e8 },
      { strike: 755, gex: 3.967e8 },
      { strike: 735, gex: 3.908e8 },
      { strike: 723, gex: -1.61e8 },
      { strike: 720, gex: -1.14e8 },
    ],
  })

  it('SPY tonight: all three Large Gamma levels absorb', () => {
    const strip = buildLevelStrip(spy(), { maxGamma: 3 })
    const gamma = strip.filter((l) => l.kind === 'gamma')
    expect(gamma.map((l) => l.strike).sort((a, b) => a - b)).toEqual([735, 750, 755])
    for (const lv of gamma) expect(gammaBehaviour(lv)).toBe('absorbs')
    expect(gammaRole(gamma.find((l) => l.strike === 735))).toBe('cushion')   // below spot
    expect(gammaRole(gamma.find((l) => l.strike === 750))).toBe('drag')      // above spot
    expect(gammaRole(gamma.find((l) => l.strike === 755))).toBe('drag')
  })

  it('a NEGATIVE strike is a trapdoor below spot and an accelerant above it', () => {
    // The case no shipped fixture had. Dropping the 735/750/755 builds lets
    // the real negative strikes rank, which is how a reader meets one.
    const d = spy()
    d.strikes = [
      { strike: 723, gex: -1.61e8 },   // below spot
      { strike: 760, gex: -1.40e8 },   // above spot
    ]
    const strip = buildLevelStrip(d, { maxGamma: 2 })
    const below = strip.find((l) => l.strike === 723)
    const above = strip.find((l) => l.strike === 760)
    expect(gammaBehaviour(below)).toBe('amplifies')
    expect(gammaBehaviour(above)).toBe('amplifies')
    expect(gammaRole(below)).toBe('trapdoor')
    expect(gammaRole(above)).toBe('accelerant')
  })

  it('the tone splits on sign, so the chart cannot draw both the same gold', () => {
    const d = spy()
    d.strikes = [{ strike: 735, gex: 3.908e8 }, { strike: 723, gex: -1.61e8 }]
    const strip = buildLevelStrip(d, { maxGamma: 2 })
    expect(levelTone(strip.find((l) => l.strike === 735))).toBe('gamma')
    expect(levelTone(strip.find((l) => l.strike === 723))).toBe('gamma_amp')
  })

  it('⛔ a Floor is NEVER a trapdoor: its minus sign is convention, not behaviour', () => {
    // put_wall.gex is negative on every ticker, every time. Reading a sign off
    // a classified wall would mark every floor on every chart as a hole.
    const strip = buildLevelStrip(spy(), { maxGamma: 3 })
    const floor = strip.find((l) => l.name === 'Floor')
    expect(floor.gex).toBeLessThan(0)
    expect(gammaBehaviour(floor)).toBeNull()
    expect(gammaRole(floor)).toBeNull()
    expect(levelTone(floor)).toBe('support')   // unchanged
  })

  it('spot and the flip carry no behaviour', () => {
    const strip = buildLevelStrip(spy(), { maxGamma: 3 })
    expect(gammaRole(strip.find((l) => l.kind === 'spot'))).toBeNull()
    expect(gammaRole(strip.find((l) => l.name === 'Flip Line'))).toBeNull()
    expect(gammaBehaviour(null)).toBeNull()
    expect(gammaBehaviour({ kind: 'gamma', gex: 0 })).toBeNull()
  })
})

// The two SPY readings that told opposite stories three hours apart, both
// taken off the live screen on 2026-12-27. Total GEX was +$4.18B for both.
const SPY_1805 = { spot: 740.23, zg: 739.03 }  // "Safety net ON", range card
const SPY_2106 = { spot: 737.60, zg: 737.75 }  // "drops accelerate", size down

describe('the flip margin says WHICH SIDE, and admits when it cannot tell', () => {
  it('⛔ a spot just BELOW the flip is below it, however small the gap', () => {
    // The defect: ((737.60-737.75)/737.75*100).toFixed(1) === "-0.0", and
    // parseFloat("-0.0") >= 0 is TRUE, so the footer printed "0% above".
    expect(((SPY_2106.spot - SPY_2106.zg) / SPY_2106.zg * 100).toFixed(1)).toBe('-0.0')
    expect(parseFloat('-0.0') >= 0).toBe(true)

    const m = flipMargin(SPY_2106.spot, SPY_2106.zg)
    expect(m.above).toBe(false)
    expect(m.text).toContain('below')
    expect(m.text).not.toContain('above')
  })

  it('does not collapse a card-reversing gap to "0.0%"', () => {
    const m = flipMargin(SPY_2106.spot, SPY_2106.zg)
    expect(m.text).toBe('0.02% below')
    // A whole-dollar read of the same two numbers is what misled: $737 vs $738.
    expect(SPY_2106.spot.toFixed(0)).toBe('738')
    expect(SPY_2106.zg.toFixed(0)).toBe('738')
    expect(Math.abs(SPY_2106.spot - SPY_2106.zg)).toBeLessThan(0.2)
  })

  it('⭐ calls BOTH SPY readings "at the flip", so the story stops swinging', () => {
    const a = flipMargin(SPY_1805.spot, SPY_1805.zg)
    const b = flipMargin(SPY_2106.spot, SPY_2106.zg)
    expect(a.above).toBe(true)
    expect(b.above).toBe(false)      // genuinely opposite sides
    expect(a.atFlip).toBe(true)      // and both too close to assert a regime
    expect(b.atFlip).toBe(true)
  })

  it('mirrors the backend at-wall band, and ends where it ends', () => {
    expect(AT_FLIP_PCT).toBe(0.3)    // api/gex_service.py at_wall_threshold_pct
    expect(flipMargin(100 * (1 + 0.0029), 100).atFlip).toBe(true)
    expect(flipMargin(100 * (1 - 0.0029), 100).atFlip).toBe(true)
    expect(flipMargin(100 * (1 + 0.0031), 100).atFlip).toBe(false)
    expect(flipMargin(100 * (1 - 0.0031), 100).atFlip).toBe(false)
  })

  it('reads a real distance normally', () => {
    const m = flipMargin(700, 738)
    expect(m.atFlip).toBe(false)
    expect(m.above).toBe(false)
    expect(m.text).toBe('5.1% below')
    expect(flipMargin(780, 738).text).toBe('5.7% above')
  })

  it('spot exactly on the line is above it, not below', () => {
    const m = flipMargin(738, 738)
    expect(m.pct).toBe(0)
    expect(m.above).toBe(true)
    expect(m.atFlip).toBe(true)
  })

  it('returns null rather than a wrong side when it has no numbers', () => {
    expect(flipMargin(null, 738)).toBeNull()
    expect(flipMargin(740, null)).toBeNull()
    expect(flipMargin(0, 738)).toBeNull()
    expect(flipMargin(740, 0)).toBeNull()
    expect(flipMargin(undefined, undefined)).toBeNull()
    expect(flipMargin(NaN, 738)).toBeNull()
  })
})
