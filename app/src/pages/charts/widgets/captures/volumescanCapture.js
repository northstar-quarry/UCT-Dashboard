// The Volume Surge capture, ONE builder for both doors: the ranked names as they stood, top 100, and how many there were.
import { getJson, isOffline, captureFailure } from './captureFetch'
import { readBoardOpts } from './boardOpts'

export const VOLUME_ROWS = 100

// Rank so the strongest tier is ALWAYS on top: lit rows first, then tier DESC (a T5 print outranks a T2 no matter its
// sustained RVOL), then the underlying signal strength (eff / RVOL) as the tiebreak.
export const byTierDesc = (a, b) => {
  const la = a.lit ? 1 : 0, lb = b.lit ? 1 : 0
  if (la !== lb) return lb - la
  const ta = a.tier || 0, tb = b.tier || 0
  if (ta !== tb) return tb - ta
  const ea = a.eff ?? a.rvol ?? 0, eb = b.eff ?? b.rvol ?? 0
  return eb - ea
}

/** The live read for a widget's filters and (optional) custom list; null for an empty list, which reads nothing. */
export function volumeScanUrl(opts, list) {
  if (list && !list.syms?.length) return null
  const minRvol = Number(opts?.minRvol) || 2
  const minBurst = opts?.minBurst == null ? 3 : Number(opts.minBurst)
  const minMove = opts?.minMove == null ? 0.25 : Number(opts.minMove)
  const k = opts?.minDollarK == null ? 0 : Number(opts.minDollarK)
  const dollar = Number.isFinite(k) && k > 0 ? `&min_dollar=${Math.round(k * 1000)}` : ''
  const syms = list ? `&syms=${encodeURIComponent(list.syms.join(','))}` : ''
  return `/api/volume-scan/live?show_all=1&limit=300&min_rvol=${minRvol}&min_burst=${minBurst}&min_move=${minMove}${dollar}${syms}`
}

/** The frozen capture. Pure: `rows` are the ranked rows on screen (a name still waiting for its first reading is not one). */
export function buildVolumeScanCapture({ rows, data }, { listName, showLogos }) {
  const read = rows.filter((r) => !r.pending)
  return {
    window: data?.window || 'rth', asof: data?.asof || null, listName: listName || 'Top 1,000', showLogos: !!showLogos, total: read.length,
    rows: read.slice(0, VOLUME_ROWS).map((r) => ({
      sym: r.sym, tier: r.tier || 1, lit: !!r.lit, rvol: r.rvol ?? null, move: r.move ?? null, pct: r.pct ?? null, price: r.price ?? null,
    })),
  }
}

export async function slashCapture() {
  if (isOffline()) return { ok: false, reason: 'offline' }
  const { prefs, opts } = await readBoardOpts('volumescan')
  let lists = prefs?.volume_scan_lists
  if (typeof lists === 'string') { try { lists = JSON.parse(lists) } catch { lists = [] } }
  const list = (Array.isArray(lists) ? lists : []).find((l) => l?.id === opts.volActive && l?.syms?.length) || null
  const res = await getJson(volumeScanUrl(opts, list))
  if (!res.ok || !res.data || typeof res.data !== 'object') return captureFailure()
  if (res.data.window === 'closed') return { ok: false, reason: 'empty', message: 'Volume Surge runs 4 AM to 8 PM ET on trading days, so nothing was added.' }
  const rows = [...(res.data.rows || [])].sort(byTierDesc)
  if (!rows.length) return { ok: false, reason: 'empty', message: 'Volume Surge is still warming up. Try again in a minute.' }
  return { ok: true, payload: buildVolumeScanCapture({ rows, data: res.data }, { listName: list?.name, showLogos: opts.showLogos === true }) }
}
