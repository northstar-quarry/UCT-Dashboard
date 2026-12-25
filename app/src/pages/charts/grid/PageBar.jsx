// app/src/pages/charts/grid/PageBar.jsx
//
// Multi Chart SCAN in the top bar (owner 2026-12-23). One button opens the scan LIBRARY: everything a member can page
// through, on shelves: their watchlists, UCT's themes (under UCT's sectors), UCT's sectors, industry groups, breadth (by
// family), the UCT ready-made lists and live scans, with one search across all of it. While a list is on, the bar shows it
// as one quiet group: the list's name and size, the pager (‹ 2 / 6 ›, PageUp / PageDown), a family switch for breadth and
// the sort.
//
// Peer fill stays its own button: typing a ticker with Peer fill on fills that ticker's peers, and that takes the grid
// over from scanning (useMultiChartState). Picking a list here turns Peer fill off. One owner of the cells at a time.
//
// UCT Signature · Quiet Pro (docs/uct-signature-style.md §2c): ghost buttons, a soft pill for what is open, green only
// for "on", neutral counts, no gold.

import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchCatalog, SORTS, sortLabel, sortable } from './pageSources'
import styles from './PageBar.module.css'

const Svg = ({ d, size = 14, w = 2 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
)
const I = {
  scan: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  chev: 'm6 9 6 6 6-6',
  prev: 'm15 6-6 6 6 6',
  next: 'm9 6 6 6-6 6',
  sort: 'M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4',
  check: 'm5 12 5 5 9-10',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  refresh: 'M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4',
  stop: 'M6 6l12 12M18 6 6 18',
}

// The shelves, in the order the library lists them.
const SHELVES = [
  { id: 'mine', label: 'Watchlists' },
  { id: 'themes', label: 'Themes' },
  { id: 'sectors', label: 'Sectors' },
  { id: 'industries', label: 'Industries' },
  { id: 'breadth', label: 'Breadth' },
  { id: 'uct', label: 'UCT lists' },
  { id: 'scans', label: 'Live scans' },
]
const SHELF_OF = { wl: 'mine', theme: 'themes', sector: 'sectors', industry: 'industries', breadth: 'breadth', scan: 'scans' }
const SHORT_SORT = { today: '% Today', rs: 'RS', high: '52w high', m3: '3M', earn: 'Earnings' }

// Module cache: the catalog changes rarely; re-read when the library opens after 5 minutes.
let catalogCache = null
let catalogAt = 0

function useCatalog(open) {
  const [cat, setCat] = useState(catalogCache)
  useEffect(() => {
    if (!open) return undefined
    if (catalogCache && Date.now() - catalogAt < 300_000) return undefined
    let live = true
    fetchCatalog().then(c => { catalogCache = c; catalogAt = Date.now(); if (live) setCat(c) })
    return () => { live = false }
  }, [open])
  return cat
}

/** A menu that closes on an outside press and on Escape (element-scoped: no document key listener, TERM-063). */
function usePopover() {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])
  const onKeyDown = (e) => { if (open && e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }
  return [open, setOpen, ref, onKeyDown]
}

function Row({ label, hint, tag, on, onClick }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={!!on} className={`${styles.item}${on ? ' ' + styles.itemOn : ''}`} onClick={onClick}>
      <span className={styles.itemLbl}>{label}</span>
      {tag && <span className={styles.tagSm}>{tag}</span>}
      {hint != null && hint !== '' && <span className={styles.hint}>{hint}</span>}
      <span className={styles.check}>{on && <Svg d={I.check} size={13} w={2.6} />}</span>
    </button>
  )
}

/** Every shelf's rows, as `{ shelf: [{ head?, rows: [{src, hint}] }] }`: groups with an optional heading. */
function shelvesOf(cat) {
  if (!cat) return {}
  const sectorName = Object.fromEntries((cat.sectors || []).map(s => [s.id, s.name]))
  const groupBy = (items, keyOf, order) => {
    const m = new Map()
    for (const it of items) { const k = keyOf(it) || 'Other'; if (!m.has(k)) m.set(k, []); m.get(k).push(it) }
    const keys = [...m.keys()].sort((a, b) => (order ? order(a) - order(b) : 0) || a.localeCompare(b))
    return keys.map(k => ({ head: k, rows: m.get(k) }))
  }
  const sectorOrder = (name) => { const i = (cat.sectors || []).findIndex(s => s.name === name); return i < 0 ? 99 : i }
  const themeRows = (cat.themes || []).map(t => ({ src: { kind: 'theme', id: t.id, name: t.name }, hint: t.count, group: sectorName[t.sector] || (t.sector === 'macro' ? 'Index & Macro' : '') }))
  const breadthRows = []
  if (cat.breadth.length) breadthRows.push({ src: { kind: 'breadth', id: 'all', name: 'All breadth, by family' }, hint: `${cat.breadth.length} families` })
  for (const f of cat.breadth) breadthRows.push({ src: { kind: 'pb', id: f.id, name: f.name }, hint: f.count })
  return {
    mine: [{ rows: cat.mine.map(l => ({ src: { kind: 'wl', id: l.id, name: l.name }, hint: l.count })) }],
    themes: groupBy(themeRows, r => r.group, (k) => (k === 'Index & Macro' ? -1 : sectorOrder(k))),
    sectors: [{ rows: (cat.sectors || []).map(s => ({ src: { kind: 'sector', id: s.id, name: s.name }, hint: `${s.themes} themes` })) }],
    industries: groupBy((cat.industries || []).map(x => ({ src: { kind: 'industry', id: x.id, name: x.name }, hint: x.count, group: x.sector })), r => r.group),
    breadth: [{ rows: breadthRows }],
    uct: cat.uct.map(sec => ({ head: sec.category, rows: sec.lists.map(l => ({ src: { kind: 'pb', id: l.id, name: l.name }, hint: l.count })) })),
    scans: [{ rows: cat.scans.map(s => ({ src: { kind: 'scan', id: s.id, name: s.name }, hint: 'live' })) }],
  }
}

const shelfOfSrc = (src) => {
  if (!src) return null
  if (src.kind === 'pb') return catalogCache?.breadth?.some(f => f.id === src.id) ? 'breadth' : 'uct'
  return SHELF_OF[src.kind] || null
}

function Library({ mc, pager, close }) {
  const cat = useCatalog(true)
  const [q, setQ] = useState('')
  const all = useMemo(() => shelvesOf(cat), [cat])
  const count = (id) => (all[id] || []).reduce((n, g) => n + g.rows.length, 0)
  const [shelf, setShelf] = useState(() => shelfOfSrc(pager.src) || (catalogCache?.mine?.length ? 'mine' : 'themes'))
  const cur = pager.src
  const isOn = (src) => !!cur && cur.kind === src.kind && cur.id === src.id
  const pick = (src) => { mc.startPaging(src); close() }
  const needle = q.trim().toLowerCase()

  // A search reads every shelf at once; each hit says which shelf it is on.
  const hits = useMemo(() => {
    if (!needle) return null
    const out = []
    for (const sh of SHELVES) for (const g of all[sh.id] || []) for (const r of g.rows) {
      if (r.src.name.toLowerCase().includes(needle)) out.push({ ...r, tag: sh.label })
    }
    return out.slice(0, 200)
  }, [needle, all])

  const groups = all[shelf] || []
  return (
    <div className={`${styles.menu} ${styles.library}`} role="dialog" aria-label="Scan library" data-testid="page-source-menu">
      <div className={styles.searchRow}>
        <span className={styles.searchIcon}><Svg d={I.search} size={14} /></span>
        <input
          className={styles.search}
          placeholder="Search themes, sectors, industries, watchlists…"
          aria-label="Search the scan library"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoFocus
        />
      </div>
      <div className={styles.libBody}>
        {!hits && (
          <nav className={styles.shelves} aria-label="Library shelves" role="tablist" aria-orientation="vertical">
            {SHELVES.map(sh => (
              <button key={sh.id} type="button" role="tab" aria-selected={shelf === sh.id} className={`${styles.shelf}${shelf === sh.id ? ' ' + styles.shelfOn : ''}`} onClick={() => setShelf(sh.id)} data-testid={`scan-shelf-${sh.id}`}>
                <span>{sh.label}</span>
                {cat && <span className={styles.shelfN}>{count(sh.id) || ''}</span>}
              </button>
            ))}
          </nav>
        )}
        <div className={styles.scroll} role="menu" aria-label={hits ? 'Search results' : SHELVES.find(s => s.id === shelf)?.label}>
          {!cat && <div className={styles.note}>Loading the library…</div>}
          {hits && hits.map(r => <Row key={`${r.src.kind}:${r.src.id}`} label={r.src.name} tag={r.tag} hint={r.hint} on={isOn(r.src)} onClick={() => pick(r.src)} />)}
          {hits && cat && !hits.length && <div className={styles.note}>Nothing matches “{q}”</div>}
          {!hits && cat && groups.map((g, gi) => (
            <div key={g.head || gi}>
              {g.head && <div className={styles.section}>{g.head}</div>}
              {g.rows.map(r => <Row key={`${r.src.kind}:${r.src.id}`} label={r.src.name} hint={r.hint} on={isOn(r.src)} onClick={() => pick(r.src)} />)}
            </div>
          ))}
          {!hits && cat && shelf === 'mine' && !count('mine') && <div className={styles.note}>No watchlists yet: make one on the Watchlists page.</div>}
        </div>
      </div>
      {pager.on && (
        <div className={styles.libFoot}>
          <button type="button" className={styles.footBtn} onClick={() => { pager.refresh(); close() }}><Svg d={I.refresh} size={13} />Refresh list</button>
          <button type="button" className={styles.footBtn} onClick={() => { mc.stopPaging(); close() }}><Svg d={I.stop} size={13} />Stop scanning</button>
        </div>
      )}
    </div>
  )
}

function SortMenu({ mc, pager, close }) {
  return (
    <div className={styles.menu} role="menu" aria-label="Sort the list" style={{ width: 220 }}>
      <div className={styles.section}>Sort by</div>
      {SORTS.map(s => (
        <Row key={s.id} label={s.label} on={pager.sort === s.id} onClick={() => { mc.setPageField({ sort: s.id, at: 0 }); close() }} />
      ))}
      <div className={styles.note}>Best first. Each chart shows its number.</div>
    </div>
  )
}

export default function PageBar({ mc, pager }) {
  const [srcOpen, setSrcOpen, srcRef, srcKeyDown] = usePopover()
  const [sortOpen, setSortOpen, sortRef, sortKeyDown] = usePopover()
  const n = pager.pages.length
  const cur = pager.cur
  const range = cur ? `Charts ${cur.start + 1}–${cur.start + cur.syms.length} of ${pager.total}` : ''
  const families = pager.sections.length > 1 ? pager.sections : null
  const name = pager.src?.name || 'Scan'

  return (
    <div className={`${styles.bar}${pager.on ? ' ' + styles.barOn : ''}`} data-testid="page-bar" data-guide="workspace.gridPaging">
      <div className={styles.root} ref={srcRef} onKeyDown={srcKeyDown}>
        <button
          type="button"
          className={`${styles.chip}${pager.on ? ' ' + styles.chipOn : ''}${srcOpen ? ' ' + styles.chipOpen : ''}`}
          aria-haspopup="dialog"
          aria-expanded={srcOpen}
          aria-label={pager.on ? `Scanning ${name}: open the scan library` : 'Scan: open the scan library'}
          title={pager.on ? `Scanning ${name}` : 'Scan through themes, sectors, industries, breadth or a watchlist, a page at a time'}
          onClick={() => { setSortOpen(false); setSrcOpen(o => !o) }}
          data-testid="page-source-chip"
        >
          <span className={styles.glyphIn}><Svg d={I.scan} size={13} w={2} /></span>
          <span className={styles.name}>{name}</span>
          {pager.on && pager.total > 0 && <span className={styles.count}>{pager.total}</span>}
          <span className={styles.chev}><Svg d={I.chev} size={12} w={2.5} /></span>
        </button>
        {srcOpen && <Library mc={mc} pager={pager} close={() => setSrcOpen(false)} />}
      </div>

      {pager.on && (
        <>
          <span className={styles.pager} aria-label="Pages">
            <button type="button" className={styles.pgBtn} aria-label="Previous page (PageUp)" title="Previous page (PageUp)" disabled={n < 2} onClick={() => pager.go(-1)} data-testid="page-prev"><Svg d={I.prev} size={14} w={2.2} /></button>
            <span className={styles.pg} title={range} aria-live="polite" data-testid="page-label">
              {pager.loading && !n ? '…' : n ? <>{pager.at + 1}<span className={styles.pgOf}>/{n}</span></> : '0'}
            </span>
            <button type="button" className={styles.pgBtn} aria-label="Next page (PageDown)" title="Next page (PageDown)" disabled={n < 2} onClick={() => pager.go(1)} data-testid="page-next"><Svg d={I.next} size={14} w={2.2} /></button>
          </span>
          {families && (
            <span className={styles.seg} role="tablist" aria-label="Breadth family">
              {families.map((f, i) => {
                const first = pager.pages.findIndex(p => p.section === i)
                const on = cur?.section === i
                return (
                  <button key={f.label} type="button" role="tab" aria-selected={on} className={`${styles.segBtn}${on ? ' ' + styles.segOn : ''}`} onClick={() => pager.goTo(first)}>
                    {f.label.replace(/\s*breadth$/i, '')}
                  </button>
                )
              })}
            </span>
          )}
          {sortable(pager.src) && <div className={styles.root} ref={sortRef} onKeyDown={sortKeyDown}>
            <button type="button" className={`${styles.chip} ${styles.sortChip}${sortOpen ? ' ' + styles.chipOpen : ''}`} aria-haspopup="menu" aria-expanded={sortOpen}
              aria-label={`Sort: ${sortLabel(pager.sort)}`} title={`Sort: ${sortLabel(pager.sort)}`} onClick={() => { setSrcOpen(false); setSortOpen(o => !o) }}>
              <span className={styles.glyphIn}><Svg d={I.sort} size={13} /></span>
              {pager.sort !== 'list' && <span className={styles.name}>{SHORT_SORT[pager.sort]}</span>}
            </button>
            {sortOpen && <SortMenu mc={mc} pager={pager} close={() => setSortOpen(false)} />}
          </div>}
          {pager.error && <span className={styles.err} role="status">{pager.error}</span>}
        </>
      )}
    </div>
  )
}
