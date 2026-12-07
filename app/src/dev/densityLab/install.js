// Density Lab (dev only, VITE_DENSITY_LAB=1) — a floating panel that flips the /charts board's
// widget chrome between variants (header height, second row, search, column headers, footers,
// row density, the Themes index row, gutters) and measures how much of each widget is chrome.
// Plain DOM, no React: it never re-renders the app. Choices persist in localStorage.
import './densityLab.css'

const KEY = 'densityLab.v1'

const GROUPS = [
  { id: 'header', label: 'Widget header', hint: 'tabs · title · window buttons',
    opts: [['36', '36 px (now)'], ['32', '32'], ['28', '28'], ['24', '24'], ['hover', 'Show on hover']] },
  { id: 'subrow', label: 'Second row', hint: 'Today · 1W · 1M · Close/Open',
    opts: [['34', 'Now'], ['28', '28'], ['24', '24'], ['hover', 'Show on hover']] },
  { id: 'search', label: 'Search rows', hint: 'search box + set picker',
    opts: [['show', 'Now'], ['slim', 'Slim'], ['hover', 'Show on hover'], ['hide', 'Hide']] },
  { id: 'colhead', label: 'Column headers', hint: '"Theme … 1D", list columns',
    opts: [['show', 'Now'], ['slim', 'Slim'], ['hide', 'Hide']] },
  { id: 'footer', label: 'Footers', hint: '"2205 stocks · Updated …"',
    opts: [['show', 'Now'], ['slim', 'Slim'], ['hover', 'Show on hover'], ['hide', 'Hide']] },
  { id: 'rows', label: 'Row height', hint: 'list rows',
    opts: [['normal', 'Now'], ['compact', 'Compact'], ['dense', 'Dense']] },
  { id: 'index', label: 'Theme index row', hint: '"Shipping Index · Equal weight"',
    opts: [['show', 'Now'], ['slim', 'Slim'], ['hide', 'Hide']] },
  { id: 'gutter', label: 'Space between widgets', hint: '',
    opts: [['normal', 'Now'], ['tight', 'Tight'], ['flush', 'Flush']] },
]

const DEFAULTS = Object.fromEntries(GROUPS.map(g => [g.id, g.opts[0][0]]))

const PRESETS = [
  ['Now (production)', DEFAULTS],
  ['Tight', { header: '28', subrow: '28', search: 'slim', colhead: 'slim', footer: 'slim', rows: 'compact', index: 'slim', gutter: 'tight' }],
  ['Max rows', { header: '24', subrow: '24', search: 'hover', colhead: 'hide', footer: 'hover', rows: 'compact', index: 'hide', gutter: 'tight' }],
  ['Chrome on hover', { header: 'hover', subrow: '28', search: 'hover', colhead: 'slim', footer: 'hover', rows: 'normal', index: 'show', gutter: 'normal' }],
  ['Terminal dense', { header: '24', subrow: '24', search: 'hide', colhead: 'hide', footer: 'hide', rows: 'dense', index: 'hide', gutter: 'flush' }],
]

function load() {
  try { return { ...DEFAULTS, measure: true, min: false, ...JSON.parse(localStorage.getItem(KEY) || '{}') } } catch { return { ...DEFAULTS, measure: true, min: false } }
}
let state = load()
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)) } catch { /* private mode */ } }

function apply() {
  const html = document.documentElement
  for (const g of GROUPS) {
    const v = state[g.id]
    if (v === g.opts[0][0]) html.removeAttribute(`data-dl-${g.id}`)
    else html.setAttribute(`data-dl-${g.id}`, v)
  }
  save()
  render()
  scheduleMeasure()
}

// ── Measure: per widget, how much of its height is chrome vs the scrolling list ──────────────
function scrollerOf(frame) {
  let best = null
  for (const el of frame.querySelectorAll('div, ul, section, table, tbody')) {
    const h = el.clientHeight
    if (h < 30 || (best && h <= best.clientHeight)) continue
    const oy = getComputedStyle(el).overflowY
    if (oy === 'auto' || oy === 'scroll') best = el
  }
  return best
}
function rowHeightIn(scroller) {
  const kids = [...scroller.querySelectorAll('[class*="_stockRow_"], [class*="_groupRow_"], [class*="_listRow_"], [class*="_wlRow_"], [class*="_row_"]')]
    .map(k => k.getBoundingClientRect().height).filter(h => h >= 12 && h <= 60).sort((a, b) => a - b)
  return kids.length ? kids[Math.floor(kids.length / 2)] : null
}
let measureTimer = 0
function scheduleMeasure() { clearTimeout(measureTimer); measureTimer = setTimeout(measure, 180) }
const totals = { frames: 0, chrome: 0, height: 0 }
function measure() {
  document.querySelectorAll('.dl-badge').forEach(b => b.remove())
  totals.frames = 0; totals.chrome = 0; totals.height = 0
  if (!state.measure) { render(); return }
  for (const frame of document.querySelectorAll('.uct-frame')) {
    const H = frame.getBoundingClientRect().height
    if (H < 60) continue
    const sc = scrollerOf(frame)
    if (!sc) continue
    const content = sc.getBoundingClientRect().height
    const chrome = Math.max(0, Math.round(H - content))
    const rh = rowHeightIn(sc)
    const rows = rh ? Math.floor(content / rh) : null
    const pct = Math.round((chrome / H) * 100)
    totals.frames++; totals.chrome += chrome; totals.height += H
    const b = document.createElement('div')
    b.className = 'dl-badge' + (pct >= 45 ? ' dl-bad' : '')
    b.innerHTML = `chrome <b>${chrome}px · ${pct}%</b>${rows != null ? ` · ${rows} rows` : ''}`
    if (getComputedStyle(frame).position === 'static') frame.style.position = 'relative'
    frame.appendChild(b)
  }
  render()
}

// ── Panel ───────────────────────────────────────────────────────────────────────────────────
let panel = null
function render() {
  if (!panel) return
  panel.classList.toggle('dl-min', !!state.min)
  const avg = totals.height ? Math.round((totals.chrome / totals.height) * 100) : null
  const presetName = (PRESETS.find(([, p]) => GROUPS.every(g => (p[g.id] ?? DEFAULTS[g.id]) === state[g.id])) || [])[0]
  panel.innerHTML = `
    <div class="dl-head">
      <span class="dl-title">Density lab</span>
      <span class="dl-sub">${avg != null ? `chrome ${avg}% avg` : ''}</span>
      <button class="dl-icon" data-act="min" title="${state.min ? 'Expand' : 'Collapse'} (Alt+Shift+D)">${state.min ? '▴' : '▾'}</button>
    </div>
    <div class="dl-body">
      <div class="dl-card">
        <div class="dl-label">Presets <span class="dl-hint">${presetName ? presetName : 'custom'}</span></div>
        <div class="dl-opts">${PRESETS.map(([n], i) => `<button class="dl-opt${presetName === n ? ' on' : ''}" data-preset="${i}">${n}</button>`).join('')}</div>
      </div>
      ${GROUPS.map(g => `
        <div class="dl-card">
          <div class="dl-label">${g.label} <span class="dl-hint">${g.hint}</span></div>
          <div class="dl-opts">${g.opts.map(([v, l]) => `<button class="dl-opt${state[g.id] === v ? ' on' : ''}" data-g="${g.id}" data-v="${v}">${l}</button>`).join('')}</div>
        </div>`).join('')}
      <div class="dl-row">
        <button class="dl-btn ghost" data-act="measure">${state.measure ? 'Hide' : 'Show'} measurements</button>
        <button class="dl-btn" data-act="copy">Copy my picks</button>
      </div>
      <div class="dl-stat">${totals.frames ? `<b>${totals.frames}</b> widgets measured. Red badge = 45%+ of the widget is chrome.` : 'Open /charts to measure the board.'}</div>
    </div>`
}
function onClick(e) {
  const t = e.target.closest('button')
  if (!t) return
  if (t.dataset.g) { state[t.dataset.g] = t.dataset.v; apply(); return }
  if (t.dataset.preset) { Object.assign(state, DEFAULTS, PRESETS[+t.dataset.preset][1]); apply(); return }
  const act = t.dataset.act
  if (act === 'min') { state.min = !state.min; save(); render() }
  if (act === 'measure') { state.measure = !state.measure; save(); measure() }
  if (act === 'copy') {
    const picks = Object.fromEntries(GROUPS.map(g => [g.id, state[g.id]]))
    navigator.clipboard?.writeText('Density lab picks: ' + JSON.stringify(picks))
    t.textContent = 'Copied'
    setTimeout(render, 900)
  }
}
function makeDraggable() {
  let sx = 0, sy = 0, ox = 0, oy = 0, drag = false
  panel.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.dl-head') || e.target.closest('button')) return
    const r = panel.getBoundingClientRect()
    drag = true; sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top
    panel.setPointerCapture(e.pointerId)
  })
  panel.addEventListener('pointermove', (e) => {
    if (!drag) return
    panel.style.left = `${ox + e.clientX - sx}px`; panel.style.top = `${oy + e.clientY - sy}px`; panel.style.bottom = 'auto'
  })
  panel.addEventListener('pointerup', () => { drag = false })
}

function mount() {
  panel = document.createElement('div')
  panel.id = 'density-lab'
  panel.addEventListener('click', onClick)
  document.body.appendChild(panel)
  makeDraggable()
  apply()
  window.addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && (e.key === 'D' || e.key === 'd')) { state.min = !state.min; save(); render() }
  })
  window.addEventListener('resize', scheduleMeasure)
  // Re-measure as the board changes (opening a theme, switching tabs, resizing a widget). A timer,
  // not a MutationObserver: live price cells mutate the DOM many times a second.
  document.addEventListener('click', (e) => { if (!panel.contains(e.target)) setTimeout(scheduleMeasure, 120) }, true)
  setInterval(() => { if (state.measure && !document.hidden) measure() }, 2000)
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount)
else mount()
