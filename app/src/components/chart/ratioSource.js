// app/src/components/chart/ratioSource.js — what a chart of a ratio READS: one store key per symbol, and the custom
// timeframe made from them. One owner: the chart's hook (./useRatioPrimary) and the double buffer's "what would it draw
// now" (./useDoubleBuffer barsNowFor) ask here, so the two can never read different keys.

import { getBarStore } from '../../data/barStore'
import { prepareDailyForDisplay, prepareForDisplay } from '../../data/barStore/prefetch'
import { ratioBarsNow } from '../../data/ratio/ratioFeed'
import { parseRatio } from '../../lib/ratioSymbol'
import { isPairShaped } from '../../lib/cryptoPairs'
import { chartKeyFor } from './useBarSnapshotBars'
import { deriveCustomTf } from './customTfRows'
import { baseBarsFor, isNativeTf, resampleSpec } from './timeframes'

/** A pair's candles exist outside the stock sessions: a ratio with one is read in the extended grid. */
export const ratioExtended = (ratio, showExtended) => !!showExtended || (ratio ? ratio.legs.some(isPairShaped) : false)

/** `{ ratio, keys, extended, spec, view, resample }`, or null (not a ratio, or a timeframe the store does not read). */
export function ratioSourceFor(sym, resolvedTf, { showExtended = false, replayCutoff = null, windowTo = null } = {}) {
  const ratio = resolvedTf ? parseRatio(sym) : null
  if (!ratio) return null
  const extended = ratioExtended(ratio, showExtended)
  const spec = isNativeTf(resolvedTf) ? null : resampleSpec(resolvedTf, { extended })
  const keys = ratio.legs.map((leg) => chartKeyFor({ sym: leg, resolvedTf, showExtended: extended, replayCutoff, hasOverride: false,
    viewWindow: windowTo == null ? null : { to: windowTo } }))
  if (keys.some((k) => !k)) return null
  return { ratio, keys, extended, spec, view: spec ? `${resolvedTf}|${extended}` : '', resample: spec ? (rows) => deriveCustomTf(rows, spec) : null }
}

/** The candles a chart of this ratio would draw NOW from what the store holds, or null. Asks for nothing. */
export function ratioBarsNowFor(sym, resolvedTf, opts) {
  const src = ratioSourceFor(sym, resolvedTf, opts)
  return src ? ratioBarsNow(getBarStore(), src) : null
}

/** Every symbol's own switch prepare (what a press on that symbol runs), for a ratio about to be opened. */
export function prepareRatioLegs(legs, tf, { signal, showExtended, need }) {
  const spec = isNativeTf(tf) ? null : resampleSpec(tf)
  const base = spec ? String(spec.base) : String(tf)
  const rows = spec ? baseBarsFor(String(tf), need) : need
  const dated = base === 'D' || base === 'W' || base === 'M'
  return Promise.all(legs.map((leg) => (dated
    ? prepareDailyForDisplay(leg, base, { signal, cover: rows })
    : prepareForDisplay(leg, base, { signal, showExtended, need: rows }))))
}
