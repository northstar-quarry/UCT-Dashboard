// app/src/pages/charts/grid/pageSources.js
//
// Multi Chart Scan (owner 2026-12-23): any list becomes pages of charts. This module knows the SOURCES a member can
// flip through and how to turn one into an ordered list of symbols:
//
//   wl     the member's own watchlists              GET /api/watchlists?include_items=0&include_prebuilt=0, then /{id}?slim=1
//   pb     UCT ready-made lists (ETF, index, community, Sunday Scans)   GET /api/watchlists/prebuilt?include_items=0
//   breadth  the UCT breadth families as ONE source, one section per family (the prebuilt "Breadth" category lists)
//   scan   live scans (top gainers, IPOs, volume)   SCAN_ENDPOINTS (ScannerResults)
//   theme  a theme / peer group, all of it          GET /api/groups/{id}/top?n=64
//   sector   a UCT sector (the theme taxonomy): its themes' ETFs, then every chartable holding, largest first
//   industry a UCT industry group (the ones Peer fill and the NH/NL scanner use), largest first
//            both: GET /api/groups/taxonomy, /api/groups/taxonomy/members
//
// A resolved source is `{ sections: [{ label, syms }] }`. Flat lists have one section; breadth has one per family, and
// the pager turns a page at every section boundary, so one press shows every moving-average breadth line, the next
// momentum, and so on.
//
// Every fetch degrades to an empty shape: a cold backend leaves the menu shorter, never the board broken.

// ⛔ No import of the ScannerResults widget: gridLayouts reads this module, and the widget would drag its whole tree into
// every grid import. The scan routes are `/api/scans/<id>`, the same table as its SCAN_ENDPOINTS.
export const SCAN_SOURCES = [
  { id: 'top-gainers-30d', name: 'Top gainers · 30 days' },
  { id: 'top-gainers-60d', name: 'Top gainers · 60 days' },
  { id: 'top-gainers-90d', name: 'Top gainers · 90 days' },
  { id: 'ipo-1y', name: 'IPOs · last year' },
  { id: 'highest-volume-1y', name: 'Highest volume · 1 year' },
  { id: 'highest-volume-ever', name: 'Highest volume ever' },
]

// The sort options. `list` keeps the source's own order (a scan's rank, a watchlist's order).
export const SORTS = [
  { id: 'list', label: 'List order' },
  { id: 'today', label: '% today' },
  { id: 'rs', label: 'RS rank' },
  { id: 'high', label: 'Near 52-week high' },
  { id: 'm3', label: '3-month change' },
  { id: 'earn', label: 'Next earnings' },
]
export const sortLabel = (id) => (SORTS.find(s => s.id === id) || SORTS[0]).label

const KINDS = new Set(['wl', 'pb', 'breadth', 'scan', 'theme', 'sector', 'industry'])
const BREADTH_RE = /breadth/i

/** Breadth series are not stocks: no RS rank, earnings or 52-week high to sort by. They keep their family order. */
export const sortable = (src) => !!src && src.kind !== 'breadth' && !(src.kind === 'pb' && /breadth|momentum|highs|regime/i.test(src.name || ''))

/** A stable key for a source (cache + "new since your last visit"). */
export const srcKey = (src) => (src ? `${src.kind}:${src.id}` : '')

/** Persisted source shape, or null. Allow-list: a bad save degrades to "not paging". */
export function sanitizeSrc(s) {
  if (!s || typeof s !== 'object' || !KINDS.has(s.kind)) return null
  const id = typeof s.id === 'string' && s.id ? s.id.slice(0, 80) : null
  if (!id) return null
  const name = typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 80) : id
  return { kind: s.kind, id, name }
}

async function getJson(url, init) {
  try {
    const r = await fetch(url, init)
    if (!r.ok) return null
    return await r.json()
  } catch { return null }
}

const postJson = (url, body) => getJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

const up = (s) => (typeof s === 'string' ? s.trim().toUpperCase() : '')
const uniq = (list) => [...new Set(list.map(up).filter(Boolean))]

/**
 * The scan library's catalog: `{ mine, uct: [{category, lists}], breadth, scans, themes, sectors, industries }`.
 * Lists carry `{id, name, count}`. `sectors` are UCT's (`{id, name, themes}`, in UCT's order); themes carry their
 * `sector` id; industries carry the market sector they sit in.
 */
export async function fetchCatalog() {
  const [mine, prebuilt, groups, tax] = await Promise.all([
    getJson('/api/watchlists?include_items=0&include_prebuilt=0'),
    getJson('/api/watchlists/prebuilt?include_items=0'),
    getJson('/api/groups'),
    getJson('/api/groups/taxonomy'),
  ])
  const own = (Array.isArray(mine) ? mine : [])
    .filter(w => w && w.id && w.name && !w.is_prebuilt)
    .map(w => ({ id: String(w.id), name: w.name, count: w.item_count ?? null }))
  const uct = []
  const breadth = []
  for (const p of (Array.isArray(prebuilt) ? prebuilt : [])) {
    if (!p || !p.id || !p.name) continue
    const row = { id: String(p.id), name: p.name, count: p.item_count ?? null }
    const cat = p.category || 'UCT lists'
    if (BREADTH_RE.test(cat)) { breadth.push(row); continue }
    // The dated Sunday Scans archive: only the newest issue (it answers to a stable alias), never a wall of dates.
    if (p.issue_date && !p.alias) continue
    let sec = uct.find(s => s.category === cat)
    if (!sec) { sec = { category: cat, lists: [] }; uct.push(sec) }
    sec.lists.push(p.alias_label ? { ...row, name: p.alias_label } : row)
  }
  // The breadth families in the order the Breadth page reads them (api/services/breadth_symbols.GROUP_ORDER).
  const famRank = (name) => { const i = [/^ma\b/i, /momentum/i, /high/i, /score|regime/i].findIndex(re => re.test(name)); return i < 0 ? 9 : i }
  breadth.sort((a, b) => famRank(a.name) - famRank(b.name))
  const themes = (Array.isArray(groups?.groups) ? groups.groups : [])
    .filter(g => g && g.id && g.name && !String(g.id).startsWith('industry:'))
    .map(g => ({ id: g.id, name: g.name, count: g.chartable ?? g.total ?? null, sector: g.sector_id || '' }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const sectors = (Array.isArray(tax?.sectors) ? tax.sectors : [])
    .filter(x => x && x.id && x.name).map(x => ({ id: x.id, name: x.name, themes: x.themes ?? 0 }))
  const industries = (Array.isArray(tax?.industries) ? tax.industries : [])
    .filter(x => x && x.name).map(x => ({ id: x.name, name: x.name, count: x.count ?? null, sector: x.sector || '' }))
  return { mine: own, uct, breadth, scans: SCAN_SOURCES, themes, sectors, industries }
}

async function watchlistSyms(id) {
  const wl = await getJson(`/api/watchlists/${encodeURIComponent(id)}?slim=1`)
  return uniq((wl?.items || []).map(i => i?.sym))
}

/** Resolve a source to `{ sections: [{label, syms}] }` (empty sections dropped). */
export async function resolveSource(src, catalog = null) {
  if (!src) return { sections: [] }
  let sections = []
  if (src.kind === 'wl' || src.kind === 'pb') {
    sections = [{ label: src.name, syms: await watchlistSyms(src.id) }]
  } else if (src.kind === 'breadth') {
    const fams = catalog?.breadth || (await fetchCatalog()).breadth
    const lists = await Promise.all(fams.map(f => watchlistSyms(f.id)))
    sections = fams.map((f, i) => ({ label: f.name, syms: lists[i] }))
  } else if (src.kind === 'scan') {
    const url = SCAN_SOURCES.some(x => x.id === src.id) ? `/api/scans/${src.id}` : null
    const j = url ? await getJson(url) : null
    sections = [{ label: src.name, syms: uniq((j?.results || []).map(r => r?.ticker || r?.sym || r?.symbol)) }]
  } else if (src.kind === 'theme') {
    const j = await getJson(`/api/groups/${encodeURIComponent(src.id)}/top?n=64&by=today`)
    const syms = uniq(j?.syms || [])
    // The theme's ETF leads, as Peer fill pins it.
    const etf = up(j?.etf)
    sections = [{ label: src.name, syms: etf ? [etf, ...syms.filter(s => s !== etf)] : syms }]
  } else if (src.kind === 'sector' || src.kind === 'industry') {
    const j = await getJson(`/api/groups/taxonomy/members?kind=${src.kind}&name=${encodeURIComponent(src.id)}&n=150`)
    const syms = uniq(j?.syms || [])
    const etfs = uniq(j?.etfs || [])   // a sector leads with its themes' ETFs
    sections = [{ label: src.name, syms: [...etfs, ...syms.filter(s => !etfs.includes(s))] }]
  }
  return { sections: sections.filter(s => s.syms.length) }
}

// ── Sorting ──────────────────────────────────────────────────────────────────
// One read per sort for the WHOLE list (the watchlist's own whole-list endpoints), never per symbol.

const FACT_FOR = { rs: 'rs_rank', high: 'dist_52w_high_pct', m3: 'chg_pct_3m' }
const CHUNK = 250

async function liveChanges(syms) {
  const out = {}
  for (let i = 0; i < syms.length; i += CHUNK) {
    const batch = syms.slice(i, i + CHUNK)
    const j = await getJson(`/api/live-prices?tickers=${encodeURIComponent(batch.join(','))}`)
    const prices = (j && typeof j === 'object') ? (j.prices || j) : {}
    for (const s of batch) {
      const v = prices?.[s]?.change_pct
      if (Number.isFinite(v)) out[s] = v
    }
  }
  return out
}

/**
 * `{ SYM: number|string }` — the value each symbol is sorted by, for the whole list. Symbols with no value are absent
 * (breadth series, micro-caps outside the snapshot): they sort last, in list order.
 */
export async function fetchMetric(sort, syms) {
  if (!syms.length || sort === 'list') return {}
  if (sort === 'today') return liveChanges(syms.slice(0, 1500))
  if (sort === 'earn') {
    const j = await postJson('/api/watchlists/bulk-meta', { tickers: syms.slice(0, 2500) })
    const out = {}
    for (const [s, row] of Object.entries(j?.results || {})) if (row?.next_earnings) out[s] = String(row.next_earnings).slice(0, 10)
    return out
  }
  const field = FACT_FOR[sort]
  if (!field) return {}
  const j = await postJson('/api/watchlists/column-facts', { tickers: syms.slice(0, 2500), fields: [field] })
  const out = {}
  for (const [s, row] of Object.entries(j?.results || {})) {
    const raw = row?.[field]
    const v = raw === null || raw === undefined || raw === '' ? NaN : Number(raw)   // null is "no value", never 0
    if (Number.isFinite(v)) out[s] = v
  }
  return out
}

const today = () => new Date().toISOString().slice(0, 10)

/** Order `syms` by `metric` for `sort` (best first). Stable: ties and missing values keep list order. */
export function sortSyms(syms, sort, metric) {
  if (sort === 'list' || !metric) return syms
  const now = today()
  const key = (s) => {
    const v = metric[s]
    if (v === undefined) return null
    if (sort === 'earn') return v >= now ? v : null   // past dates are not "next"
    return v
  }
  const idx = new Map(syms.map((s, i) => [s, i]))
  return [...syms].sort((a, b) => {
    const ka = key(a); const kb = key(b)
    if (ka === null && kb === null) return idx.get(a) - idx.get(b)
    if (ka === null) return 1
    if (kb === null) return -1
    if (ka === kb) return idx.get(a) - idx.get(b)
    if (sort === 'earn') return ka < kb ? -1 : 1     // soonest first
    return kb - ka                                    // biggest first (dist from high is ≤ 0: nearest first)
  })
}

/** The short tag a cell shows for its sort value, or ''. */
export function metricLabel(sort, v) {
  if (v === undefined || v === null) return ''
  const pct = (n) => `${n > 0 ? '+' : ''}${n.toFixed(1)}%`
  if (sort === 'today') return `${pct(v)} today`
  if (sort === 'rs') return `RS ${Math.round(v)}`
  if (sort === 'high') return v >= -0.05 ? 'At 52w high' : `${Math.abs(v).toFixed(1)}% off high`
  if (sort === 'm3') return `3M ${pct(v)}`
  if (sort === 'earn') {
    const d = new Date(`${v}T12:00:00`)
    return Number.isNaN(d.getTime()) ? '' : `Earns ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
  }
  return ''
}

// ── Pages ────────────────────────────────────────────────────────────────────

/**
 * Cut sections into pages of `per` charts: `[{ section, label, start, syms }]`. A page never spans two sections;
 * `start` is the 0-based position of its first symbol in the whole (sorted) list.
 */
export function buildPages(sections, per) {
  const n = Math.max(1, per | 0)
  const pages = []
  let offset = 0
  sections.forEach((sec, si) => {
    for (let i = 0; i < sec.syms.length; i += n) {
      pages.push({ section: si, label: sec.label, start: offset + i, syms: sec.syms.slice(i, i + n) })
    }
    offset += sec.syms.length
  })
  return pages
}

// ── "New since your last visit" ──────────────────────────────────────────────
// Kept on this device (localStorage, ONE exact key), bounded: the last 24 sources, 1,500 symbols each.
const SEEN_KEY = 'uct.multichart.pageSeen.v1'

function readSeen() {
  try { const v = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} }
}

/** The symbols of `all` that were not in this source the last time it was opened; then remember `all`. */
export function takeNewSince(key, all) {
  if (!key) return new Set()
  const seen = readSeen()
  const prev = Array.isArray(seen[key]?.syms) ? new Set(seen[key].syms) : null
  const fresh = prev ? new Set(all.filter(s => !prev.has(s))) : new Set()
  seen[key] = { at: Date.now(), syms: all.slice(0, 1500) }
  const keep = Object.entries(seen).sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0)).slice(0, 24)
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(keep))) } catch { /* full or blocked: no dots */ }
  return fresh
}
