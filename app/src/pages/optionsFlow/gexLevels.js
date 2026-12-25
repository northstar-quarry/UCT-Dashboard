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
