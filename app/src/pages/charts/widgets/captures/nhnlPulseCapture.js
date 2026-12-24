// The H/L Pulse capture, ONE builder for both doors. The server keeps only a rolling ~4 hours of points, so the line is a
// freeze. Up to 2,880 points would put ~80 KB in a note: they are averaged into at most 480 (a point every ~30 s), while
// the readout and the session peak are taken from the full series first, so no number changes.
import { getJson, isOffline, captureFailure } from './captureFetch'
import { NHNL_CLOSED } from './nhnlCapture'

export const PULSE_URL = '/api/nhnl/series'
export const PULSE_POINTS = 480

const round = (n, k = 10) => Math.round(n * k) / k
/** The strip's numbers: the last four points averaged (so they don't jitter), and the session peak. */
export function pulseStats(series) {
  const recent = series.slice(-4)
  const avg = (k) => (recent.length ? recent.reduce((s, p) => s + (p[k] || 0), 0) / recent.length : 0)
  const peak = (k) => round(series.reduce((m, p) => Math.max(m, p[k] || 0), 0))
  return { hi: round(avg('hi')), lo: round(avg('lo')), peakHi: peak('hi'), peakLo: peak('lo') }
}

/** `[[epoch ms, highs, lows]]`, averaged down to at most `max` points; the last point keeps its own time. */
export function thinSeries(series, max = PULSE_POINTS) {
  const step = Math.max(1, Math.ceil(series.length / max))
  const out = []
  for (let i = 0; i < series.length; i += step) {
    const b = series.slice(i, i + step)
    const mean = (k) => round(b.reduce((s, p) => s + (p[k] || 0), 0) / b.length, 100)
    out.push([new Date(b[b.length - 1].t).getTime(), mean('hi'), mean('lo')])
  }
  return out
}

/** The frozen capture. Pure. */
export const buildPulseCapture = (data) => ({
  window: data.window || 'rth', asof: data.asof || null, series: thinSeries(data.series), stats: pulseStats(data.series),
})

export async function slashCapture() {
  if (isOffline()) return { ok: false, reason: 'offline' }
  const res = await getJson(PULSE_URL)
  if (!res.ok || !res.data || typeof res.data !== 'object') return captureFailure()
  if (res.data.window === 'closed') return { ok: false, reason: 'empty', message: NHNL_CLOSED }
  if (!res.data.series?.length) return { ok: false, reason: 'empty', message: 'The H/L Pulse has no readings yet, so nothing was added.' }
  return { ok: true, payload: buildPulseCapture(res.data) }
}
