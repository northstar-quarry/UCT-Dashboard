/**
 * ⭐ Charts · saved views — a member's own named charts in the Chart ▾ menu (owner
 * 2026-12-01). Stored inside the member's existing chart preferences document
 * (`breadth_charts_state.views`), so they follow the member across devices and add no new
 * preference key. Pure: the component reads and writes through these.
 */
export const MAX_VIEWS = 12
export const MAX_NAME = 40

/** The fields a view captures — what is plotted and how, never the data. */
const FIELDS = ['selected', 'priceKey', 'range', 'layout', 'transform', 'ma', 'bands', 'ftd', 'drawdowns', 'priceLog', 'priceMa']

export function cleanName(name) {
  return String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME)
}

/** Only well-formed views survive a read: a named object with at least one series. */
export function readViews(raw, isKnownKey = () => true) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const v of raw) {
    if (!v || typeof v !== 'object') continue
    const name = cleanName(v.name)
    const selected = Array.isArray(v.selected) ? v.selected.filter(isKnownKey) : []
    if (!name || !selected.length) continue
    out.push({ ...pick(v), name, selected })
    if (out.length >= MAX_VIEWS) break
  }
  return out
}

function pick(v) {
  const o = {}
  for (const f of FIELDS) if (v[f] !== undefined) o[f] = v[f]
  return o
}

/** Save `view` under `name`: the same name replaces in place, a new one goes first. */
export function saveView(views, name, view) {
  const clean = cleanName(name)
  if (!clean) return views
  const entry = { ...pick(view), name: clean }
  const at = views.findIndex(v => v.name.toLowerCase() === clean.toLowerCase())
  if (at >= 0) return views.map((v, i) => (i === at ? entry : v))
  return [entry, ...views].slice(0, MAX_VIEWS)
}

export function deleteView(views, name) {
  return views.filter(v => v.name !== name)
}
