// The Scanner widget's library (owner 11-28, design A "library rail"): Prebuilt · Community ·
// My scans, the scan rail's twin of watchlistLibrary.js. ONE pick key per scan, so the rail,
// the widget's opts and the results view can never disagree about what a scan is.
//
//   <presetKey>        a curated live scan served by /api/scans/<key> (presetScans.js) — the
//                      key is bare so every widget saved before the rail keeps working
//   starter:<id>       a UCT starter screen (a filter spec, /api/screener/saved-screens → starters)
//   mine:<id>          the member's own saved screen
//   community:<id>     a screen another member shared (/api/screener/community-screens)
import useSWR, { mutate as swrMutate } from 'swr'
import { PRESET_SCANS } from './presetScans'

export const SAVED_SCREENS_URL = '/api/screener/saved-screens'
export const COMMUNITY_SCREENS_URL = '/api/screener/community-screens'
export const SCREENER_META_URL = '/api/screener/meta'

const jsonFetcher = (url) => fetch(url, { credentials: 'include' }).then((r) => (r.ok ? r.json() : null))

export const SCAN_TABS = [
  { key: 'prebuilt', label: 'Prebuilt' },
  { key: 'community', label: 'Community' },
  { key: 'mine', label: 'My scans' },
]

// The live curated scans sit in their own groups, after the starter screens' groups.
const PRESET_GROUP = { volume: 'Volume', listings: 'New listings', gainers: 'Top gainers' }

export const presetPick = (p) => ({ key: p.key, name: p.name, tab: 'prebuilt', kind: 'preset' })
export const starterPick = (s) => ({ key: `starter:${s.id}`, name: s.name, tab: 'prebuilt', kind: 'spec', spec: s.spec })
export const minePick = (s) => ({ key: `mine:${s.id}`, name: s.name, tab: 'mine', kind: 'spec', spec: s.spec })
export const communityPick = (s) => ({ key: `community:${s.id}`, name: s.name, tab: 'community', kind: 'spec', spec: s.spec })

/** Is this scan key one of the curated live scans (served by /api/scans/<key>)? */
export const isPresetKey = (key) => PRESET_SCANS.some((p) => p.key === key)

const matches = (q) => {
  const t = String(q || '').trim().toLowerCase()
  if (!t) return () => true
  return (s) => `${s.name || ''} ${s.description || ''}`.toLowerCase().includes(t)
}

/** The three libraries, filtered by `query`. Prebuilt is grouped (starter groups first, in the
 *  server's order, then the live curated scans); Community and My scans are flat. */
export function useScanLibrary(query = '', enabled = true) {
  const { data: saved } = useSWR(enabled ? SAVED_SCREENS_URL : null, jsonFetcher, { revalidateOnFocus: false, dedupingInterval: 30_000 })
  const { data: comm } = useSWR(enabled ? COMMUNITY_SCREENS_URL : null, jsonFetcher, { revalidateOnFocus: false, dedupingInterval: 60_000 })
  const keep = matches(query)

  const groups = []
  const byName = new Map()
  const groupOf = (name) => {
    if (!byName.has(name)) { const g = { name, items: [] }; byName.set(name, g); groups.push(g) }
    return byName.get(name)
  }
  for (const s of (saved?.starters || [])) {
    if (!s?.spec || !keep(s)) continue
    groupOf(s.group || 'More scans').items.push({ ...starterPick(s), hint: s.description || null })
  }
  for (const p of PRESET_SCANS) {
    if (!keep(p)) continue
    groupOf(PRESET_GROUP[p.category] || 'More scans').items.push({ ...presetPick(p), hint: p.description || null })
  }
  const mine = (saved?.saved || []).filter(keep).map((s) => ({ ...minePick(s), id: s.id, isPublic: !!s.is_public, hint: null }))
  const community = (comm?.screens || []).filter(keep).map((s) => ({
    ...communityPick(s), id: s.id, mineToo: !!s.mine, owner: s.owner_name || 'Member',
    hint: `${s.name} · shared by ${s.mine ? 'you' : (s.owner_name || 'a member')}`,
  }))
  return {
    prebuiltGroups: groups.filter((g) => g.items.length),
    community,
    mine,
    loaded: saved !== undefined,
    // every scan the member can open, for resolving the open scan's current spec
    all: [...groups.flatMap((g) => g.items), ...mine, ...community],
  }
}

/** The screener's filter registry (labels, types, units, presets, columns). Measured server
 *  side and cached; asked for once per session. */
export function useScreenerMeta(enabled = true) {
  const { data } = useSWR(enabled ? SCREENER_META_URL : null, jsonFetcher, { revalidateOnFocus: false, dedupingInterval: 10 * 60_000 })
  return data || null
}

async function send(url, method, body) {
  const r = await fetch(url, {
    method, credentials: 'include',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!r.ok) throw new Error(`${method} ${url} ${r.status}`)
  return r.json()
}

export const refreshScanLibrary = () => Promise.all([swrMutate(SAVED_SCREENS_URL), swrMutate(COMMUNITY_SCREENS_URL)])
export const createScan = (name, spec, isPublic = false) => send(SAVED_SCREENS_URL, 'POST', { name, spec, is_public: !!isPublic })
export const updateScan = (id, fields) => send(`${SAVED_SCREENS_URL}/${id}`, 'PUT', fields)
export const deleteScan = (id) => send(`${SAVED_SCREENS_URL}/${id}`, 'DELETE')
export const countScan = (spec) => send('/api/screener/count', 'POST', spec)
export const runScan = (spec) => send('/api/screener/scan', 'POST', spec)

// "20M" / "$2B" / "25%" / "1,500" → a number. Empty or junk → null.
export function parseAmount(text) {
  const t = String(text ?? '').trim().replace(/[$,%\s]/g, '')
  if (!t) return null
  const m = /^(-?\d*\.?\d+)([kmbt])?$/i.exec(t)
  if (!m) return null
  const mult = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[(m[2] || '').toLowerCase()] || 1
  return Number(m[1]) * mult
}
// A stored number back to how a member would type it (2e9 → "2B" for dollar fields).
export function showAmount(v, unit) {
  if (v == null || v === '') return ''
  const n = Number(v)
  if (!Number.isFinite(n)) return String(v)
  if (unit === '$' || Math.abs(n) >= 1e6) {
    for (const [s, d] of [['T', 1e12], ['B', 1e9], ['M', 1e6], ['K', 1e3]]) {
      if (Math.abs(n) >= d) return `${+(n / d).toFixed(2)}${s}`
    }
  }
  return String(+n.toFixed(4))
}


// ── days, for the "As of" picker and the past-day banner ──
const pad2 = (n) => String(n).padStart(2, '0')
export const isoOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
export const dateOf = (iso) => { const [y, m, d] = String(iso).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1) }
export const fmtDay = (iso, withWeekday = false) => dateOf(iso).toLocaleDateString('en-US', { ...(withWeekday ? { weekday: 'short' } : {}), month: 'short', day: 'numeric', year: 'numeric' })

/** The past-date archive's range ({earliest, latest, sessions}); asked once per session of the page. */
export function useAsOfInfo(enabled = true) {
  const { data } = useSWR(enabled ? '/api/screener/asof/info' : null, jsonFetcher, { revalidateOnFocus: false, dedupingInterval: 10 * 60_000 })
  return data || null
}
