/**
 * ⭐ Charts · the studies a reader can lay over a series (owner 2026-12-01: "more things
 * the user can study"). Pure array math, nulls honoured everywhere: a null is an ABSENT
 * reading, so it never becomes a zero, never enters an average, and an average that
 * would need it is absent too.
 */

const isNum = v => typeof v === 'number' && Number.isFinite(v)

/** Simple moving average over the last `n` readings; null until `n` real readings exist
 *  in the window (a gap inside the window makes that point absent, never a short average). */
export function movingAverage(values, n) {
  const out = new Array(values?.length ?? 0).fill(null)
  if (!values?.length || !(n > 1)) return out
  let sum = 0
  let count = 0
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]
    if (isNum(v)) { sum += v; count += 1 }
    const j = i - n
    if (j >= 0 && isNum(values[j])) { sum -= values[j]; count -= 1 }
    if (i >= n - 1 && count === n) out[i] = sum / n
  }
  return out
}

/** The q-quantile (0..1) of the real readings, linear between ranks; null when there are none. */
export function quantile(values, q) {
  const xs = (values ?? []).filter(isNum).sort((a, b) => a - b)
  if (!xs.length) return null
  const pos = (xs.length - 1) * Math.max(0, Math.min(1, q))
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return xs[lo] + (xs[hi] - xs[lo]) * (pos - lo)
}

/** Mean and (population) standard deviation of the real readings. */
export function meanStd(values) {
  let n = 0
  let sum = 0
  for (const v of values ?? []) if (isNum(v)) { n += 1; sum += v }
  if (!n) return { mean: null, std: null, n: 0 }
  const mean = sum / n
  let ss = 0
  for (const v of values) if (isNum(v)) ss += (v - mean) ** 2
  return { mean, std: Math.sqrt(ss / n), n }
}

/**
 * Each reading as its percentile rank (0–100) within the whole series' own history:
 * the share of real readings at or below it. Two series on different scales then read
 * on one axis — the "compare in one pane" view.
 */
export function percentileRanks(values) {
  const xs = (values ?? []).filter(isNum).sort((a, b) => a - b)
  const n = xs.length
  return (values ?? []).map(v => {
    if (!isNum(v) || !n) return null
    // Count of readings <= v (upper bound), as a share.
    let lo = 0
    let hi = n
    while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] <= v) lo = m + 1; else hi = m }
    return Math.round((lo / n) * 1000) / 10
  })
}

/** Each reading as standard deviations from the series' own mean. */
export function zScores(values) {
  const { mean, std } = meanStd(values)
  return (values ?? []).map(v => {
    if (!isNum(v) || mean === null) return null
    if (!std) return 0
    return Math.round(((v - mean) / std) * 100) / 100
  })
}

/** The "show as" transform by name: 'value' (as is), 'pctile', 'z'. */
export const TRANSFORMS = Object.freeze({
  value: { id: 'value', label: 'Values', axis: null },
  pctile: { id: 'pctile', label: 'Percentile rank', axis: 'pctile' },
  z: { id: 'z', label: 'Z-score', axis: 'z-score' },
})
export function transformValues(values, id) {
  if (id === 'pctile') return percentileRanks(values)
  if (id === 'z') return zScores(values)
  return values
}

/**
 * The band a reader can lay behind a series: its own 10th–90th percentile, or its mean
 * ± one standard deviation, over the loaded history. Null when it cannot be computed.
 */
export function bandFor(values, kind) {
  if (kind === 'pctile') {
    const lo = quantile(values, 0.1)
    const hi = quantile(values, 0.9)
    return lo === null ? null : { lo, hi, loLabel: 'p10', hiLabel: 'p90' }
  }
  if (kind === 'sigma') {
    const { mean, std } = meanStd(values)
    return mean === null ? null : { lo: mean - std, hi: mean + std, mid: mean, loLabel: '−1σ', hiLabel: '+1σ' }
  }
  return null
}

/** Last real reading at or before index `i` (and its index), or null. */
export function lastAtOrBefore(values, i) {
  for (let k = Math.min(i, (values?.length ?? 0) - 1); k >= 0; k -= 1) {
    if (isNum(values[k])) return { value: values[k], index: k }
  }
  return null
}

/** First real reading at or after index `i` (bounded by `end`), or null. */
export function firstAtOrAfter(values, i, end = (values?.length ?? 0) - 1) {
  for (let k = Math.max(0, i); k <= end; k += 1) {
    if (isNum(values[k])) return { value: values[k], index: k }
  }
  return null
}

/** The change in a series from `n` sessions before index `i` to `i` (absolute and %). */
export function changeOver(values, i, n) {
  const now = isNum(values?.[i]) ? values[i] : null
  const then = i - n >= 0 && isNum(values?.[i - n]) ? values[i - n] : null
  if (now === null || then === null) return null
  return { abs: now - then, pct: then !== 0 ? ((now - then) / Math.abs(then)) * 100 : null }
}

/**
 * Statistics for one series over the visible window [start, end]: the readings a member
 * studies — where it ended, how far it moved, its range and mean, and where the last
 * reading sits within the window (percentile).
 */
export function windowStats(values, start, end) {
  const slice = (values ?? []).slice(start, end + 1)
  const real = slice.filter(isNum)
  if (!real.length) return null
  const first = firstAtOrAfter(values, start, end)
  const last = lastAtOrBefore(values, end)
  let min = Infinity
  let max = -Infinity
  let sum = 0
  for (const v of real) { if (v < min) min = v; if (v > max) max = v; sum += v }
  const below = real.filter(v => v <= last.value).length
  return {
    first: first.value,
    last: last.value,
    change: last.value - first.value,
    changePct: first.value !== 0 ? ((last.value - first.value) / Math.abs(first.value)) * 100 : null,
    min,
    max,
    mean: sum / real.length,
    pctile: Math.round((below / real.length) * 100),
    n: real.length,
  }
}

/**
 * Pearson correlation of two series over [start, end], on sessions where BOTH are real.
 * Null with fewer than 10 shared sessions (too few to mean anything) or no variance.
 */
export const MIN_CORR_SESSIONS = 10
export function correlation(a, b, start, end) {
  let n = 0
  let sa = 0
  let sb = 0
  const end2 = Math.min(end, (a?.length ?? 0) - 1, (b?.length ?? 0) - 1)
  for (let i = start; i <= end2; i += 1) {
    if (isNum(a[i]) && isNum(b[i])) { n += 1; sa += a[i]; sb += b[i] }
  }
  if (n < MIN_CORR_SESSIONS) return null
  const ma = sa / n
  const mb = sb / n
  let cov = 0
  let va = 0
  let vb = 0
  for (let i = start; i <= end2; i += 1) {
    if (isNum(a[i]) && isNum(b[i])) {
      cov += (a[i] - ma) * (b[i] - mb)
      va += (a[i] - ma) ** 2
      vb += (b[i] - mb) ** 2
    }
  }
  if (!va || !vb) return null
  return cov / Math.sqrt(va * vb)
}

/**
 * Drawdowns of a price series that reached `threshold` (0.2 = the common "bear market"
 * line): each runs from the running peak to the trough, with its depth. Derived from the
 * series on screen, so it is labelled with the index it was measured on.
 */
export function drawdownEpisodes(prices, dates, threshold = 0.2) {
  const out = []
  let peak = null
  let peakI = -1
  let trough = null
  let troughI = -1
  const close = () => {
    if (peak !== null && trough !== null && (peak - trough) / peak >= threshold) {
      out.push({ from: dates[peakI], to: dates[troughI], depth: -((peak - trough) / peak) * 100 })
    }
  }
  for (let i = 0; i < (prices?.length ?? 0); i += 1) {
    const p = prices[i]
    if (!isNum(p) || p <= 0) continue
    if (peak === null || p > peak) {
      // A new high ends the previous episode (if it ever got deep enough).
      close()
      peak = p
      peakI = i
      trough = null
      troughI = -1
    } else if (trough === null || p < trough) {
      trough = p
      troughI = i
    }
  }
  close()
  return out
}
