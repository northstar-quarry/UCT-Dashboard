// The Market Map capture, ONE builder for both doors: every plotted point on the chosen axes, as it stood. A map of more
// than 1,000 stocks keeps the 1,000 furthest from the middle (the ones a member reads off it) and says how many there were.
import { getJson, isOffline, captureFailure } from './captureFetch'
import { readBoardOpts } from './boardOpts'

export const SCATTER_DEFAULTS = { source: 'index', value: 'sp500', xKey: 'rvol', yKey: 'chg_today', sizeKey: '' }
export const SCATTER_POINTS = 1000

/** The saved universes (tabs); a single source/value from before tabs is a one-entry list. */
export function scatterUniverses(opts) {
  if (Array.isArray(opts?.universes) && opts.universes.length) return opts.universes
  const value = opts?.value ?? SCATTER_DEFAULTS.value
  return [{ source: opts?.source || SCATTER_DEFAULTS.source, value, label: value === 'sp500' ? 'S&P 500' : (opts?.value || 'S&P 500') }]
}
export const scatterDataUrl = (source, value) => `/api/scatter/data?source=${encodeURIComponent(source)}&value=${encodeURIComponent(value ?? '')}`

/** The points that have a value on every chosen axis. */
export function projectPoints(points, { xKey, yKey, sizeKey }) {
  const out = []
  for (const p of points) {
    const x = p.m[xKey], y = p.m[yKey]
    if (x == null || y == null || !isFinite(x) || !isFinite(y)) continue
    const size = sizeKey ? p.m[sizeKey] : null
    if (sizeKey && (size == null || !isFinite(size))) continue
    out.push({ sym: p.sym, dir: p.dir, x, y, size })
  }
  return out
}

const sig = (n) => (n == null ? null : Number(Number(n).toPrecision(5)))
/** The `max` points furthest from the middle, each axis measured against its own spread. */
export function spreadOut(plot, max = SCATTER_POINTS) {
  if (plot.length <= max) return plot
  const axis = (k) => {
    const v = plot.map((p) => p[k]).sort((a, b) => a - b)
    const at = (q) => v[Math.floor((v.length - 1) * q)]
    return { mid: at(0.5), span: (at(0.75) - at(0.25)) || 1 }
  }
  const X = axis('x'), Y = axis('y')
  const far = (p) => Math.hypot((p.x - X.mid) / X.span, (p.y - Y.mid) / Y.span)
  return [...plot].sort((a, b) => far(b) - far(a)).slice(0, max)
}

/** The frozen capture. Pure. */
export function buildScatterCapture({ plot, label, asof }, { source, value, xKey, yKey, sizeKey, xMeta, yMeta, sizeLabel, labelMode }) {
  const meta = (m, key) => ({ label: m?.label || key, unit: m?.unit || 'num' })
  return {
    source, value: value ?? '', label, xKey, yKey, ...(sizeKey ? { sizeKey, sizeLabel: sizeLabel || sizeKey } : {}),
    xMeta: meta(xMeta, xKey), yMeta: meta(yMeta, yKey), labelMode, asof: asof || Date.now(), total: plot.length,
    points: spreadOut(plot).map((p) => [p.sym, sig(p.x), sig(p.y), sig(p.size), p.dir === 'up' ? 1 : 0]),
  }
}

export async function slashCapture() {
  if (isOffline()) return { ok: false, reason: 'offline' }
  const { opts } = await readBoardOpts('scatter')
  const universes = scatterUniverses(opts)
  const cur = universes[Math.min(Math.max(0, opts.activeUniverse ?? 0), universes.length - 1)]
  const [res, cat] = await Promise.all([getJson(scatterDataUrl(cur.source, cur.value)), getJson('/api/scatter/metrics')])
  if (!res.ok || !res.data || typeof res.data !== 'object') return captureFailure()
  const [xKey, yKey, sizeKey] = ['xKey', 'yKey', 'sizeKey'].map((k) => opts[k] || SCATTER_DEFAULTS[k])
  const plot = projectPoints(res.data.tickers || [], { xKey, yKey, sizeKey })
  const label = cur.label || res.data.label || 'Market'
  if (!plot.length) return { ok: false, reason: 'empty', message: `There is no Market Map data for ${label} right now, so nothing was added.` }
  const by = Object.fromEntries((cat.data?.metrics || []).map((m) => [m.key, m]))
  return {
    ok: true,
    payload: buildScatterCapture({ plot, label }, {
      source: cur.source, value: cur.value, xKey, yKey, sizeKey, xMeta: by[xKey], yMeta: by[yKey], sizeLabel: by[sizeKey]?.label, labelMode: opts.labelMode || 'spotlight',
    }),
  }
}
