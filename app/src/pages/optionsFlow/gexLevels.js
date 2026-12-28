// The ordered key-levels strip: spot placed in PRICE ORDER among the levels.
//
// WHY (2026-12-25). The GEX header showed Spot, Flip Line, Ceiling, Floor and
// Total GEX as five unordered boxes, so "where am I in the structure?" had to
// be assembled in the reader's head. Putting every level on one price-ordered
// line answers it at a glance.
//
// WHAT WE HAVE TO WORK WITH. classify_gex_state returns only THREE levels:
// call_wall, put_wall and zero_gamma. Their LABELS vary across seven roles
// (Ceiling, Floor, Pin, Magnet up/down, Danger Line, Flip Line), which is not
// the same as having seven levels. The extra "large gamma" entries here are
// DERIVED: the biggest |GEX| strikes that are not already one of the three.
// That is also all a competitor's "Large Gamma 1..4" is.
//
// Pure, so the ordering rule is testable without rendering.

/** Strikes nearer than this (as a fraction of spot) are treated as the same level. */
export const DEDUPE_PCT = 0.0015

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null)

/**
 * @param {object} gexData  the /api/gex/data payload
 * @param {object} [opts]   {maxGamma: how many derived gamma levels to add}
 * @returns {Array} price-ascending [{key, name, strike, pctFromSpot, kind, role, gex}]
 *                  kind: 'spot' | 'classified' | 'gamma'
 */
export function buildLevelStrip(gexData, opts = {}) {
  const d = gexData || {}
  const spot = num(d.spot)
  if (!spot || spot <= 0) return []
  const maxGamma = opts.maxGamma == null ? 3 : opts.maxGamma

  const out = []
  const seen = []
  const take = (strike) => {
    const k = num(strike)
    if (k == null || k <= 0) return false
    if (seen.some((s) => Math.abs(s - k) / spot < DEDUPE_PCT)) return false
    seen.push(k)
    return true
  }

  // Spot first, so a level sitting on top of it loses the tie and is dropped:
  // two dots at the same place would read as two levels.
  seen.push(spot)
  out.push({ key: 'spot', name: 'Spot', strike: spot, pctFromSpot: 0,
             kind: 'spot', role: null, gex: null })

  const levels = d.levels || {}
  // Deliberate order: the walls are the levels people trade, so when a gamma
  // flip sits on a wall the WALL keeps the dot.
  for (const [key, fallback] of [['call_wall', 'Ceiling'],
                                 ['put_wall', 'Floor'],
                                 ['zero_gamma', 'Flip Line']]) {
    const lv = levels[key]
    if (!lv) continue
    const strike = num(lv.strike)
    if (!take(strike)) continue
    out.push({ key, name: lv.label || fallback, strike,
               pctFromSpot: (strike - spot) / spot * 100,
               kind: 'classified', role: lv.role || null, gex: num(lv.gex) })
  }

  const strikes = Array.isArray(d.strikes) ? d.strikes : []
  const ranked = strikes
    .map((s) => ({ strike: num(s.strike), gex: num(s.gex) || 0 }))
    .filter((s) => s.strike != null && s.gex !== 0)
    .sort((a, b) => Math.abs(b.gex) - Math.abs(a.gex))

  let added = 0
  for (const s of ranked) {
    if (added >= maxGamma) break
    if (!take(s.strike)) continue
    added += 1
    out.push({ key: `gamma_${added}`, name: `Large Gamma ${added}`, strike: s.strike,
               pctFromSpot: (s.strike - spot) / spot * 100,
               kind: 'gamma', role: null, gex: s.gex })
  }

  return out.sort((a, b) => a.strike - b.strike)
}

/** 0..1 position of a strike along the strip, given the levels drawn. */
export function stripPosition(strike, levels) {
  if (!Array.isArray(levels) || levels.length === 0) return 0
  const lo = levels[0].strike
  const hi = levels[levels.length - 1].strike
  if (!(hi > lo)) return 0.5
  const t = (strike - lo) / (hi - lo)
  return t < 0 ? 0 : t > 1 ? 1 : t
}

/**
 * Honest chain coverage, at STRIKE level.
 *
 * NOT the payload's `coveragePct`: that is trade-aware ATTRIBUTION coverage
 * (contracts with dealer-positioning data) and, worse, its counters only
 * increment when adjusted=true, so it is 0 in the tab's default naive mode.
 * Labelling that as "coverage" would put a wrong number on a trust indicator.
 * Strike level is also the honest unit for a chart drawn by strike.
 *
 * @returns {{priced: number, total: number, pct: number}|null}
 */
export function strikeCoverage(gexData) {
  const d = gexData || {}
  const priced = Array.isArray(d.strikes) ? d.strikes.length : 0
  const un = Array.isArray(d.strikesUncomputable) ? d.strikesUncomputable.length : 0
  const total = priced + un
  if (total <= 0) return null
  return { priced, total, pct: priced / total }
}

// ── Shared readers (2026-12-26) ───────────────────────────────────────────
// WHY. The strip was the header's private shape, so the CHART ranked strikes
// its own way (`bestGex` = the dominant SIDE) while the header cards showed
// NET gex. Same strike, two dollar figures on one screen: AMZN $280 read
// $127.7M on the chart and $116.4M on the card. Worse, the chart's own naming
// ("Cushion" below spot) asserted support from a number `bestGex` may have
// taken off the CALL side — so a call-heavy strike under spot drew as a floor.
// Everything below is what the chart and the GEX summary now read instead, so
// the three surfaces cannot name different levels or price the same one twice.

/** The levels a trader acts on: the strip without the spot marker. */
export function tradeLevels(strip) {
  return (Array.isArray(strip) ? strip : []).filter((l) => l && l.kind !== 'spot')
}

/** Nearest strip level strictly above `price`, or null. */
export function nextLevelAbove(strip, price) {
  const p = num(price)
  if (p == null) return null
  return tradeLevels(strip).filter((l) => num(l.strike) > p)
                           .sort((a, b) => a.strike - b.strike)[0] || null
}

/** Nearest strip level strictly below `price`, or null. */
export function nextLevelBelow(strip, price) {
  const p = num(price)
  if (p == null) return null
  return tradeLevels(strip).filter((l) => num(l.strike) < p)
                           .sort((a, b) => b.strike - a.strike)[0] || null
}

/** Largest |GEX| on the strip, for normalising line weight. Never 0. */
export function peakGex(strip) {
  return tradeLevels(strip)
    .reduce((m, l) => Math.max(m, Math.abs(num(l.gex) || 0)), 0) || 1
}

/**
 * Does a derived gamma level ABSORB movement or AMPLIFY it?
 *
 * Positive net GEX at a strike means dealers are long gamma there: they sell
 * rallies into it and buy dips from it, so price decelerates and gets pulled
 * back. Negative means they are short gamma: they buy higher and sell lower,
 * so price accelerates THROUGH. Same magnitude, opposite behaviour — a
 * -$390M strike is not a floor, it is a hole.
 *
 * ⛔ ONLY for `kind === 'gamma'`, which carries the NET of both sides. A
 * classified wall's `gex` is ONE SIDE (`put_wall.putGex` is negative by
 * CONVENTION, every time, on every ticker), so reading a sign off a Floor
 * would mark every floor on every chart as a trapdoor. That is the whole
 * reason this refuses anything but a derived level.
 */
export function gammaBehaviour(lv) {
  if (!lv || lv.kind !== 'gamma') return null
  const g = num(lv.gex)
  if (g == null || g === 0) return null
  return g > 0 ? 'absorbs' : 'amplifies'
}

/**
 * How a derived gamma level BEHAVES, as one word a reader can act on.
 *
 *            above spot    below spot
 *  absorbs   drag          cushion
 *  amplifies accelerant    trapdoor
 *
 * Behaviour comes from the sign, direction from the side of spot — so the
 * same $390M is a cushion or a trapdoor depending on data we already hold.
 *
 * ⚰️ This is NOT a return of "Speed Bump"/"Cushion", which was deleted on
 * 2026-12-26 for naming a direction off `bestGex = max(callGex, |putGex|)` —
 * a call-heavy strike BELOW spot got drawn as a floor that was not there.
 * The input here is the NET, which is the number that decides the behaviour.
 */
export function gammaRole(lv) {
  const behaviour = gammaBehaviour(lv)
  if (!behaviour) return null
  const above = (num(lv.pctFromSpot) || 0) >= 0
  if (behaviour === 'absorbs') return above ? 'drag' : 'cushion'
  return above ? 'accelerant' : 'trapdoor'
}

/**
 * Colour bucket for a level. Returned as a KEY, not a hex, because the palette
 * is the page's vocabulary — but both the strip and the chart resolve the same
 * key, so they cannot drift apart again.
 *
 * Gamma splits on BEHAVIOUR, not size: `weightFor` already says how big a
 * level is, and until 2026-12-27 nothing on the chart said which way it acts.
 */
export function levelTone(lv) {
  if (!lv) return 'gamma'
  if (lv.kind === 'spot') return 'spot'
  if (lv.kind === 'gamma') return gammaBehaviour(lv) === 'amplifies' ? 'gamma_amp' : 'gamma'
  return lv.role || ((lv.pctFromSpot || 0) >= 0 ? 'resistance' : 'support')
}

/**
 * Are two wall strikes really ONE level? True only when no priced strike lies
 * between them.
 *
 * ⛔ Do not reach for a spacing statistic here. The pin test used
 * `Math.max(spot * 0.003, 5)`, and that $5 floor is one strike on AMZN but
 * five on a $20 name — so AMZN's 270/275 pair, 1.8% apart, classified as a
 * PIN. The summary then had to invent a single price for it: the rounded
 * midpoint ($273), announced as "the pin strike this week" with a short
 * straddle on it, while the Dec-28 book at 273 was the most NEGATIVE cell in
 * the chain. A median or mean gap does not fix it either, because AMZN lists
 * 2.5 wide near the money and 5 wide in the wings, so the average is 5 and
 * 270/275 reads adjacent again. Asking what SITS BETWEEN them cannot be
 * fooled by an irregular chain: 272.5 does.
 */
export function wallsAdjacent(gexData, a, b) {
  const x = num(a), y = num(b)
  if (x == null || y == null) return false
  if (x === y) return true
  const lo = Math.min(x, y), hi = Math.max(x, y)
  const strikes = ((gexData && Array.isArray(gexData.strikes)) ? gexData.strikes : [])
    .map((s) => num(s && s.strike)).filter((s) => s != null)
  if (!strikes.length) return false
  return !strikes.some((k) => k > lo && k < hi)
}

/**
 * The backend calls a level "at" a price when the gap is under this much, as
 * a percentage. Mirrors `at_wall_threshold_pct = 0.3` in api/gex_service.py.
 */
export const AT_FLIP_PCT = 0.3

/**
 * How far spot sits from the gamma flip: the signed margin, which SIDE it is
 * on, and whether the gap is too small to assert a regime from.
 *
 * ⛔ THE SIDE COMES FROM THE RAW NUMBER, NEVER THE ROUNDED STRING. The
 * summary computed the margin as `((sp - zg) / zg * 100).toFixed(1)` and then
 * asked `parseFloat(that) >= 0` for the direction. A spot just UNDER the flip
 * gives the string "-0.0", and `parseFloat("-0.0")` is NEGATIVE ZERO, which
 * passes `>= 0`. So on 2026-12-27 SPY's footer read "0% above" on the same
 * screen whose badge read "Below danger line — drops accelerate". Every
 * margin inside 0.05% printed its direction backwards, and the two lines
 * contradicted each other on the same card.
 *
 * ⛔ AND A WHOLE-DOLLAR GAP IS A LIE AT THIS RANGE. That screen printed spot
 * $737 and the flip $738 — a dollar apart to read, at most 37 cents apart in
 * fact, because both ends go through toFixed(0). `atFlip` exists so the panel
 * can stop asserting a regime it is guessing at: SPY at 18:05 was 0.16% above
 * the flip and got "Safety net ON" with a range card, and at 21:06 was 0.02%
 * below it and got "drops accelerate" with the opposite card. Same ticker,
 * same +$4.18B of gamma, one line between them.
 *
 * ⚰️ atFlip DOES NOT RE-ROUTE ANYTHING, and must not be used to widen
 * `isPositive`. Widening that test would hand a short-gamma name the range
 * branch again — the TSLA regression #6612 closed on 2026-12-27, where a
 * "sell the condor" card printed under "drops accelerate". This says how
 * CONFIDENT the reading is; it does not say the dealers are long gamma.
 *
 * @param {number} spot
 * @param {number} zeroGamma  the flip / danger line
 * @returns {?{pct:number, above:boolean, atFlip:boolean, text:string}}
 */
export function flipMargin(spot, zeroGamma) {
  const sp = num(spot)
  const zg = num(zeroGamma)
  if (sp == null || zg == null || sp <= 0 || zg <= 0) return null
  const pct = ((sp - zg) / zg) * 100
  const magnitude = Math.abs(pct)
  // Under 0.05% a single decimal reads "0.0%", which claims there is no gap
  // about the gap that just reversed the whole card. Show what is there.
  const shown = magnitude < 0.05 ? magnitude.toFixed(2) : magnitude.toFixed(1)
  return {
    pct,
    above: pct >= 0,
    atFlip: magnitude <= AT_FLIP_PCT,
    text: shown + '% ' + (pct >= 0 ? 'above' : 'below'),
  }
}
