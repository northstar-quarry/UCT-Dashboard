// app/src/pages/charts/share/widgetPicture.js
//
// The share picture of ONE widget (owner 2026-12-30: "I want the image to render the watchlist perfectly in place, with
// all the rows the same size, all the columns the same size, very neat and organized, and a really cool graphic").
//
// It is never a photo of the widget as squeezed on the board. Off-screen, inside the widget's own element (so its colors,
// fonts and settings resolve exactly as on screen), a card is built on a framed page color with the UCT brand line under
// it, and THAT is rasterized. The live widget is never touched. Four kinds of card:
//   table   a list (Watchlist, Scanner, sorts, holdings): the list hands over real rows of its own, and every column is
//           measured on its widest value, numbers sharing one width
//   blocks  a ranking of blocks (Theme Tracker): the same rows at a comfortable width, in columns when it is long
//   chart   the chart as it stands, header included, its buttons left out
//   (none)  any other widget: its body as it stands, buttons left out, scrolled-away content included up to a limit
//
// ⛔ LAZY: loaded with import('./share/widgetPicture') on the press; modern-screenshot comes with it.

import { shotScale, SHOT_STYLE_PROPS, boardBackground } from '../workspaceShot'
import { renameIds, freezeSubgrids } from '../../breadth/today/todayCapture'
import { FRAME, brandLine, cardShadow, frameStyles, isDark, make, pageBehind, pictureStamp, set, sharerOf, sharerTag, topLine, LINE_MARK, upDownOf } from './pictureFrame'

const BLANK_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const STYLE_PROPS = Object.freeze([...SHOT_STYLE_PROPS, 'content', 'zoom'])
const MAX_BODY_H = 1500     // a plain copy grows to show scrolled-away content up to this
export const ROWS_PER_PANEL = 40   // a longer list goes side by side

const slug = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50).replace(/-$/, '')

/** `uct-<widget>-<title>-<YYYY-MM-DD-HHmm>.png`, local time. */
export function pictureFilename(label, title, when = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  const stamp = `${when.getFullYear()}-${p(when.getMonth() + 1)}-${p(when.getDate())}-${p(when.getHours())}${p(when.getMinutes())}`
  const parts = [slug(label) || 'widget', slug(title)].filter((v, i, a) => v && a.indexOf(v) === i)
  return `uct-${parts.join('-')}-${stamp}.png`
}

/** The widths of a list's columns: text by its own widest value, every number column the same. `natural` = each column's
 *  widest content (px), `kinds` = 'sym' | 'text' | 'num'. The table is never narrower than `min`: the spare is shared. */
export function columnWidths(natural, kinds, min = 440) {
  const num = Math.max(0, ...natural.filter((_, i) => kinds[i] === 'num')) + 30
  const w = natural.map((n, i) => Math.ceil(kinds[i] === 'num' ? Math.max(num, 84) : kinds[i] === 'sym' ? Math.min(n, 280) + 26 : Math.min(n, 260) + 26))
  const spare = min - w.reduce((a, b) => a + b, 0)
  return spare > 0 ? w.map((x) => x + Math.floor(spare / w.length)) : w
}

/** `n` items as panels of at most `per`, as even as they come, in reading order. */
export function splitPanels(items, per, maxPanels = 3) {
  const n = Math.min(maxPanels, Math.max(1, Math.ceil(items.length / per)))
  const each = Math.ceil(items.length / n)
  return Array.from({ length: n }, (_, i) => items.slice(i * each, (i + 1) * each)).filter((p) => p.length)
}

/** The surface a widget really paints: a color, and its gradient when it has one. */
function surfaceOf(el, root) {
  let image = null
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    const cs = getComputedStyle(n)
    if (!image && /gradient/.test(cs.backgroundImage)) image = cs.backgroundImage
    if (image || n === root) break
    if (cs.backgroundColor && !/^(transparent|rgba\([^)]*,\s*0\))$/.test(cs.backgroundColor)) break
  }
  return { color: boardBackground(el), image }
}

/** What a picture never carries: controls, menus, tips, and anything a surface marked for itself. */
const DROP = ['[role="tab"]', '[role="tablist"]', 'input', 'textarea', 'select', '[data-shot-exclude]', '[data-snapshot-skip]', '[role="tooltip"]', '[role="menu"]', '[role="dialog"]',
  '[data-chrome="footer"]', '[data-guide^="widget.resize."]', '[data-uct-ctrl-slot]', '[data-guide="widget.controls"]', 'iframe', 'video'].join(',')

/** A button that only does something (an icon, "Edit", "1W"), as against a tile, a headline or a row one can open. */
function isControl(b) {
  const text = b.textContent.trim()
  if (!text || b.hasAttribute('aria-haspopup') || b.hasAttribute('aria-pressed') || b.closest('[role="group"], [role="toolbar"], [role="radiogroup"]')) return true
  const parts = [...b.querySelectorAll('*')].filter((n) => n.childElementCount === 0 && n.textContent.trim()).length
  return parts < 2 && text.length < 24 && !/[+\-−]?\d+([.,]\d+)?%?$/.test(text) && !b.closest('table, [role="row"], [role="list"], li')
}

/** Take the controls out, and any strip they leave with nothing to read in it. */
function dropControls(copy, title = '') {
  // a search box goes whole, with its glyph
  copy.querySelectorAll('input, [data-chrome="search"]').forEach((n) => { const p = n.closest('label, [role="search"]') || n.parentElement; if (p && p !== copy && !p.textContent.trim()) p.remove(); else n.remove() })
  // the widget's own heading: the picture has its title already
  if (title) [...copy.querySelectorAll('*')].filter((n) => !n.childElementCount && n.textContent.trim().toLowerCase() === title.toLowerCase()).slice(0, 1).forEach((n) => { n.textContent = '' })
  const gone = [...copy.querySelectorAll('button')].filter(isControl)
  ;[...copy.querySelectorAll(DROP), ...gone].forEach((n) => {
    if (!copy.contains(n)) return
    let p = n.parentElement
    n.remove()
    while (p && p !== copy && !p.textContent.trim() && !p.querySelector('img, canvas, svg')) { const up = p.parentElement; p.remove(); p = up }
  })
}

/** A copied tree lined up with the live one: canvases keep their pixels, scrolled boxes and form text their state. */
function copyTree(live) {
  const copy = freezeSubgrids(live, live.cloneNode(true))
  const from = live.querySelectorAll('canvas')
  copy.querySelectorAll('canvas').forEach((c, i) => {
    const src = from[i]
    if (!src?.width || !src.height) return
    c.width = src.width; c.height = src.height
    try { c.getContext('2d').drawImage(src, 0, 0) } catch { /* a lost context: blank */ }
  })
  return copy
}

/** A loaded image as data, from the pixels already on the page (no second download); null when it may not be read. */
const _pixels = new Map()
function pixelsOf(img) {
  const key = img.currentSrc || img.src
  if (_pixels.has(key)) return _pixels.get(key)
  let out = null
  try {
    const c = img.ownerDocument.createElement('canvas')
    const k = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight))
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k))
    const g = c.getContext('2d')
    g.drawImage(img, 0, 0, c.width, c.height)
    out = { bare: bareToTheEdge(g.getImageData(0, 0, c.width, c.height)), data: c.toDataURL('image/png') }
  } catch { /* another site's image: the renderer fetches it */ }
  if (_pixels.size > 600) _pixels.clear()
  _pixels.set(key, out)
  return out
}

/** A mark on nothing (or on white) whose ink runs into the ring a round crop cuts at: Apple, Micron. */
export function bareToTheEdge({ data, width: w, height: h }) {
  const blank = (x, y) => { const i = (y * w + x) * 4; return data[i + 3] < 24 || (data[i] > 243 && data[i + 1] > 243 && data[i + 2] > 243) }
  const X = w - 1, Y = h - 1
  if (![[0, 0], [X, 0], [0, Y], [X, Y]].every(([x, y]) => blank(x, y))) return false
  let ink = 0
  for (let a = 0; a < 120; a++) {
    const t = (a / 120) * 2 * Math.PI
    for (const r of [0.44, 0.48]) if (!blank(Math.round(X * (0.5 + r * Math.cos(t))), Math.round(Y * (0.5 + r * Math.sin(t))))) ink++
  }
  // a mark touches the ring here and there; a round badge fills it, and is complete as it is
  return ink > 0 && ink < 200
}

/** What the renderer still has to fetch (the page's fonts) is fetched once, not once a picture. */
const _fetched = new Map()
function fetchOnce(url) {
  if (!_fetched.has(url)) {
    const p = fetch(url).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status))))).then((b) => new Promise((resolve, reject) => {
      const f = new FileReader()
      f.onload = () => resolve(f.result); f.onerror = reject
      f.readAsDataURL(b)
    }))
    p.catch(() => _fetched.delete(url))
    _fetched.set(url, p)
  }
  return _fetched.get(url).catch(() => false)
}

/** The camera was pointed at: have the renderer ready before the press. */
export function warmPicture() { import('modern-screenshot').catch(() => {}) }

/** Logos: a loaded one shows at once (no fade in a picture); one that never loaded leaves its monogram. */
function settleImages(live, copy) {
  const from = live.querySelectorAll('img')
  copy.querySelectorAll('img').forEach((im, i) => {
    const src = from[i]
    if (!src || !src.complete || src.naturalWidth <= 2) { im.setAttribute('data-gone', ''); return }
    set(im, { opacity: 1, transition: 'none' })
    im.loading = 'eager'
    im.removeAttribute('srcset')
    const px = pixelsOf(src)
    im.src = px?.data || im.src
    const coin = im.closest('[data-company-logo]')
    if (!coin) return
    // no ring, and nothing of the letter tile showing round the logo's edge
    set(coin, { 'box-shadow': 'none', background: 'transparent' }, true)
    if (im.previousElementSibling) im.previousElementSibling.remove()
    set(im, { 'border-radius': '50%' })
    // a bare mark drawn right to its box's edge gets a little air; one with a color of its own to the edge does not
    if (px?.bare) set(im, { 'object-fit': 'contain', padding: '13%', 'box-sizing': 'border-box' }, true)
  })
  copy.querySelectorAll('[data-gone]').forEach((n) => n.remove())
}

/** Wait for `imgs` (at most `ms`): a list's rows were just drawn, their logos come from the browser's cache. */
export async function imagesReady(el, ms = 700) {
  const wait = [...el.querySelectorAll('img')].filter((i) => !i.complete)
  if (!wait.length) return
  await Promise.race([
    Promise.all(wait.map((i) => new Promise((r) => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }) }))),
    new Promise((r) => setTimeout(r, ms)),
  ])
}

// ── the cards ────────────────────────────────────────────────────────────────────────────────────────────────────

const ROW_H = 36
const ellipsis = { 'white-space': 'nowrap', overflow: 'hidden', 'text-overflow': 'ellipsis' }

/** The line between two rows: it starts and ends where the text does. */
function hairline(doc, look) {
  const n = make(doc, 'div', { height: '1px', margin: '0 13px', 'background-color': look.line })
  n.dataset.section = ''
  return n
}

/** One row of a list, rebuilt: its own cells (their colors, values and logo), laid out by the picture. */
function tableRow(doc, live, columns) {
  const inner = live.matches('[data-watch-sym]') ? live : live.querySelector('[data-watch-sym]')
  const row = make(doc, 'div', { display: 'grid', 'align-items': 'center', height: `${ROW_H}px`, 'box-sizing': 'border-box' })
  if (!inner) {   // a host's own section row
    const own = copyTree(live)
    settleImages(live, own)
    own.querySelectorAll('button svg').forEach((n) => n.remove())
    row.style.display = 'flex'
    row.appendChild(set(own, { width: '100%', border: 0, background: 'transparent' }, true))
    row.dataset.section = ''
    return row
  }
  const cells = [...inner.children]
  columns.forEach((col) => {
    const src = cells[col.index]
    const cell = make(doc, 'div', { 'min-width': 0, display: 'flex', 'align-items': 'center', 'justify-content': col.kind === 'num' ? 'flex-end' : 'flex-start', padding: '0 13px', 'box-sizing': 'border-box', overflow: 'hidden' })
    if (src) {
      const c = copyTree(src)
      settleImages(src, c)
      c.querySelectorAll('button').forEach((b) => b.remove())
      set(c, { padding: 0, margin: 0, height: 'auto', width: 'auto', 'max-width': '100%', 'min-width': 0, 'justify-content': col.kind === 'num' ? 'flex-end' : 'flex-start', 'text-align': col.kind === 'num' ? 'right' : 'left', 'font-size': col.kind === 'sym' ? '14px' : '13.5px', 'line-height': '20px', animation: 'none', transition: 'none', 'box-shadow': 'none', 'border-radius': 0, background: 'transparent' }, true)
      if (col.kind === 'num') c.querySelectorAll('*').forEach((n) => { if (n.tagName === 'SPAN') set(n, { 'min-width': 0, padding: 0, 'text-align': 'right' }, true) })
      if (inner.hasAttribute('data-stale') && col.kind === 'num') set(c, { opacity: 0.45 }, true)
      if (col.kind === 'sym') {
        c.querySelectorAll('[data-company-logo]').forEach((l) => {
          if (l.parentElement.closest('[data-company-logo]')) return
          const k = 22 / (parseFloat(l.style.width) || 22)
          const all = [l, ...l.querySelectorAll('*')], from = src.querySelector('[data-company-logo]')
          const live = from ? [from, ...from.querySelectorAll('*')] : []
          all.forEach((n, i) => {
            for (const p of ['width', 'height']) if (/px$/.test(n.style[p])) n.style[p] = `${parseFloat(n.style[p]) * k}px`
            if (live[i] && n.tagName === 'SPAN') n.style.fontSize = `${parseFloat(getComputedStyle(live[i]).fontSize) * k}px`
          })
        })
        const slots = new Set([...c.querySelectorAll('[data-company-logo]')].map((l) => l.parentElement).filter((n) => n && n !== c && !n.closest('[data-company-logo]')))
        slots.forEach((l) => set(l, { width: '22px', height: '22px', margin: '0 10px 0 0', flex: '0 0 auto', overflow: 'visible' }, true))
        c.querySelectorAll('span').forEach((t) => { if (!t.closest('[data-company-logo]') && !slots.has(t)) set(t, { 'font-size': '14px' }, true) })
      }
      cell.appendChild(c)
    }
    row.appendChild(cell)
  })
  return row
}

function tableCard(doc, src, look, mount) {
  const { columns, rows } = src
  const panels = splitPanels(rows, ROWS_PER_PANEL, columns.length > 6 ? 1 : 3)
  const wrap = make(doc, 'div', { display: 'flex', 'align-items': 'flex-start', gap: '34px' })
  const drawn = panels.map((list) => {
    const panel = make(doc, 'div', { flex: '0 0 auto' })
    const head = make(doc, 'div', { display: 'grid', 'align-items': 'center', height: '32px' })
    columns.forEach((c) => {
      const h = make(doc, 'div', { padding: '0 13px', 'box-sizing': 'border-box', display: 'flex', 'justify-content': c.kind === 'num' ? 'flex-end' : 'flex-start', 'font-size': '11.5px', 'font-weight': 600, color: c.sort ? look.ink : look.dim, 'white-space': 'nowrap' })
      h.appendChild(make(doc, 'span', {}, c.sort ? `${c.label} ${c.sort === 'asc' ? '↑' : '↓'}` : c.label))
      head.appendChild(h)
    })
    panel.appendChild(head)
    list.forEach((r) => panel.append(hairline(doc, look), tableRow(doc, r, columns)))
    wrap.appendChild(panel)
    return panel
  })
  mount(wrap)
  // Measured where it will be drawn: every column on its own widest content, then given its final width.
  const lines = drawn.flatMap((p) => [...p.children]).filter((r) => !r.hasAttribute('data-section'))
  lines.forEach((r) => { r.style.gridTemplateColumns = `repeat(${columns.length}, max-content)` })
  const natural = columns.map((_, i) => Math.max(0, ...lines.map((r) => r.children[i].getBoundingClientRect().width - 26)))
  const cols = columnWidths(natural, columns.map((c) => c.kind), drawn.length > 1 ? 340 : Math.max(440, look.min))
  const template = cols.map((w) => `${w}px`).join(' ')
  const total = cols.reduce((a, b) => a + b, 0)
  lines.forEach((r) => { r.style.gridTemplateColumns = template })
  drawn.forEach((p) => { p.style.width = `${total}px` })
  drawn.forEach((p) => p.querySelectorAll(':scope > div > div > *').forEach((c) => set(c, ellipsis)))
}

function blocksCard(doc, src, look, mount) {
  const per = src.per || 26
  const panels = splitPanels(src.groups, per)
  const wrap = make(doc, 'div', { display: 'flex', 'align-items': 'flex-start', gap: '34px' })
  panels.forEach((groups) => {
    const panel = make(doc, 'div', { width: `${panels.length > 1 ? src.width || 420 : Math.max(src.width || 420, look.min)}px`, flex: '0 0 auto' })
    groups.flat().forEach((live, i) => {
      if (i) panel.appendChild(hairline(doc, look))
      const c = copyTree(live)
      settleImages(live, c)
      c.querySelectorAll(DROP).forEach((n) => n.remove())
      c.querySelectorAll('button').forEach((n) => { if (isControl(n)) n.remove() })
      ;[c, ...c.querySelectorAll('*')].forEach((n) => src.tidy?.(n))
      panel.appendChild(set(c, { width: '100%', 'box-sizing': 'border-box', 'border-top': 0, 'border-bottom': 0 }, true))
    })
    wrap.appendChild(panel)
  })
  mount(wrap)
}

/** Any other widget: its body, its own width, without its controls; what was scrolled away is shown, up to a limit. */
function plainCard(doc, live, look, mount, title) {
  const L = [live, ...live.querySelectorAll('*')]
  const copy = copyTree(live)
  const C = [copy, ...copy.querySelectorAll('*')]
  settleImages(live, copy)
  const open = []
  if (L.length === C.length) {
    L.forEach((n, i) => {
      if (n.scrollHeight <= n.clientHeight + 4 || !/auto|scroll/.test(getComputedStyle(n).overflowY)) return
      open.push(C[i])
    })
  }
  // a chart (or a scatter) is drawn to fit its box: that box stays as it is
  const fixed = !!live.querySelector('canvas')
  const r = live.getBoundingClientRect()
  dropControls(copy, title)
  const box = make(doc, 'div', { width: `${Math.max(fixed ? 0 : 380, fixed ? 0 : look.min, Math.ceil(r.width))}px`, position: 'relative', overflow: 'hidden' })
  set(copy, { position: 'relative', inset: 'auto', width: '100%', margin: 0, border: 0, 'border-radius': 0, 'box-shadow': 'none' })
  if (fixed) set(box, { height: `${Math.ceil(r.height)}px` })
  else {
    set(copy, { height: 'auto', 'min-height': 0, 'max-height': 'none', overflow: 'visible' })
    open.forEach((n) => {
      for (let p = n; p && p !== copy.parentElement; p = p.parentElement) set(p, { height: 'auto', 'min-height': 0, 'max-height': 'none', flex: '0 0 auto', overflow: 'visible', contain: 'none' })
    })
  }
  box.appendChild(copy)
  mount(box)
  if (!fixed) {
    const bottom = box.getBoundingClientRect().top + MAX_BODY_H
    // cut between rows, never through one
    open.forEach((n) => { [...n.children].reverse().forEach((k) => { if (k.getBoundingClientRect().bottom > bottom) k.remove() }) })
    if (box.getBoundingClientRect().height > MAX_BODY_H) box.style.height = `${MAX_BODY_H}px`
  }
}

/** The symbol's logo off the chart's own header, at the size the picture's title wants. null = the header shows none. */
function titleLogo(live, size) {
  const from = live.querySelector('[data-chrome="chart-head"] [data-company-logo]')
  const was = from?.getBoundingClientRect().width
  if (!was) return null
  const logo = copyTree(from)
  settleImages(from, logo)
  const k = size / was
  const lives = [from, ...from.querySelectorAll('*')]
  if (logo.querySelectorAll('*').length === lives.length - 1) [logo, ...logo.querySelectorAll('*')].forEach((n, i) => {
    if (n.tagName === 'SPAN') n.style.fontSize = `${parseFloat(getComputedStyle(lives[i]).fontSize) * k}px`
  })
  ;[logo, ...logo.querySelectorAll('*')].forEach((n) => { for (const p of ['width', 'height']) if (/px$/.test(n.style[p])) n.style[p] = `${parseFloat(n.style[p]) * k}px` })
  set(logo, { flex: 'none', margin: 0 })
  return logo
}

/** A chart: its body as it stands, edge to edge in the card: its title is on the frame, over it. The indicator names and
 *  values printed on it stay off (owner, 2026-12-30): the lines are the picture. A pane of its own keeps its name. */
function chartCard(doc, live, look, mount) {
  const r = live.getBoundingClientRect()
  const head = live.querySelector('[data-chrome="chart-head"]')
  const headH = head && getComputedStyle(head).position !== 'absolute' ? head.getBoundingClientRect().height : 0
  const copy = copyTree(live)
  settleImages(live, copy)
  copy.querySelectorAll('[data-chrome="chart-head"], [data-chrome="chart-legend"], [data-legend-volume]').forEach((n) => n.remove())
  const holds = (n) => n.textContent.trim() || n.querySelector('svg, img, canvas')
  const gone = []
  // buttons with a figure in them (a legend value) stay; the rest leave their place empty, and so does a strip of them
  copy.querySelectorAll('button').forEach((b) => { if (!b.querySelector('canvas') && !b.closest('[data-shot-keep]')) gone.push(b) })
  copy.querySelectorAll('input, select, [data-shot-exclude], [data-chrome="chart-tools"], [role="tooltip"], [role="menu"], [role="dialog"], [role="toolbar"]').forEach((n) => gone.push(n))
  gone.forEach((n) => {
    set(n, { visibility: 'hidden' }, true)
    n.querySelectorAll('*').forEach((k) => set(k, { visibility: 'hidden' }, true))
    const p = n.parentElement
    if (p && p !== copy && [...p.children].every((k) => k.style.visibility === 'hidden' || !holds(k))) set(p, { visibility: 'hidden' }, true)
  })
  set(copy, { position: 'relative', inset: 'auto', width: `${Math.round(r.width)}px`, height: `${Math.round(r.height - headH)}px`, margin: 0, border: 0, 'border-radius': 0, 'box-shadow': 'none' })
  mount(copy)
}

// ── the frame ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Take the picture. `root` = the widget, `body` = its content box, `source` = what the widget handed over (or null),
 * `label` = its name, `type` = its kind, `user` = the member (named on it only with a name and a photo). → { blob, width, height, filename }
 */
export async function takeWidgetPicture({ root, body, source = null, label = 'Widget', type = '', user = null, now = new Date() }) {
  if (!root || !body) throw new Error('no widget to capture')
  const t0 = performance.now()
  const asked = sharerOf(user)
  const lib = await import('modern-screenshot')
  const sharer = await asked
  const src = source ? await source() : null
  const t1 = performance.now()
  const doc = root.ownerDocument
  const roots = []
  let holder = null
  try {
    const paints = src?.host || body.firstElementChild || body
    const surface = surfaceOf(paints, root)
    const dark = isDark(surface.color)
    const page = boardBackground(root.parentElement || root)
    const behind = pageBehind(surface.color, page)
    const look = {
      ink: dark ? '#f8f7f3' : '#15171b', dim: dark ? 'rgba(248, 247, 243, 0.56)' : 'rgba(21, 23, 27, 0.6)', line: dark ? 'rgba(248, 247, 243, 0.075)' : 'rgba(21, 23, 27, 0.09)',
      edge: dark ? 'rgba(248, 247, 243, 0.10)' : 'rgba(21, 23, 27, 0.12)',
    }
    holder = make(doc, 'div', frameStyles(behind, src?.up && src?.down ? src : upDownOf(paints)))
    holder.setAttribute('aria-hidden', 'true')
    holder.setAttribute('data-widget-picture', '')
    const chart = src ? src.kind === 'chart' : type === 'chart'
    const card = make(doc, 'div', {
      position: 'relative', overflow: 'hidden', 'box-sizing': 'border-box', 'border-radius': '16px', border: `1px solid ${look.edge}`,
      'background-color': surface.color, 'background-image': surface.image, color: look.ink, padding: chart ? 0 : '18px 14px 14px',
      'box-shadow': cardShadow(behind.dark),
    })
    holder.appendChild(card)
    const title = src?.title || label
    if (chart) {
      set(holder, { 'padding-top': '13px' })
      holder.insertBefore(topLine(doc, {
        logo: titleLogo(paints, LINE_MARK), title, note: src?.note, dark: behind.dark, sharer,
        name: paints.querySelector('[data-chrome="chart-head"] [data-sym-name]')?.textContent.trim(),   // only when the member shows it
      }), card)
    } else {
      const head = make(doc, 'div', { display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', gap: '24px', 'min-height': '27px', padding: '0 13px 10px', 'white-space': 'nowrap' })
      const names = make(doc, 'div', { display: 'flex', 'align-items': 'baseline', gap: '12px' })
      names.appendChild(make(doc, 'span', { 'font-size': '19px', 'font-weight': 700, color: look.ink }, title))
      const note = src ? src.note : [...paints.querySelectorAll('[role="tab"][aria-selected="true"]')].filter((t) => t.getClientRects().length && !t.closest('[data-shot-exclude]')).map((t) => t.innerText.replace(/\s+/g, ' ').trim()).find((t) => t && t !== title)
      if (note) names.appendChild(make(doc, 'span', { 'font-size': '13px', 'font-weight': 500, color: look.dim }, note))
      head.appendChild(names)
      if (sharer) head.appendChild(sharerTag(doc, sharer, look.ink))
      card.appendChild(head)
    }
    const { strip, root: markRoot } = brandLine(doc, { label, stamp: pictureStamp(now), dark: behind.dark })
    roots.push(markRoot)
    holder.appendChild(strip)
    ;(src?.host?.parentElement || body).appendChild(holder)
    // the title and the bottom line may need more room than the content: the content then fills the card
    look.min = Math.ceil(holder.getBoundingClientRect().width) - 2 * FRAME - 30
    const mount = (el) => card.appendChild(el)
    if (src?.kind === 'table') tableCard(doc, src, look, mount)
    else if (src?.kind === 'blocks') blocksCard(doc, src, look, mount)
    else if (chart) chartCard(doc, paints, look, mount)
    else plainCard(doc, paints, look, mount, title)
    renameIds(card)

    const r = holder.getBoundingClientRect()
    const width = Math.ceil(r.width), height = Math.ceil(r.height)
    if (!(width > 0 && height > 0)) throw new Error('the picture has no size')
    const scale = shotScale(width, height)
    const t2 = performance.now()
    const blob = await lib.domToBlob(holder, {
      type: 'image/png', width, height, scale, dpi: 96 * scale, backgroundColor: page,
      includeStyleProperties: STYLE_PROPS, timeout: 10000, fetch: { placeholderImage: BLANK_PNG }, fetchFn: fetchOnce,
      style: { position: 'static', left: '0', zIndex: 'auto' },
    })
    if (import.meta.env?.DEV) console.debug(`[widget-shot] ${type}: rows ${Math.round(t1 - t0)} ms, layout ${Math.round(t2 - t1)} ms, picture ${Math.round(performance.now() - t2)} ms; ${holder.querySelectorAll('*').length} elements, ${width}x${height}`)
    if (!blob?.size) throw new Error('empty picture')
    return { blob, width: Math.round(width * scale), height: Math.round(height * scale), filename: pictureFilename(label, title === label ? '' : title, now) }
  } finally {
    roots.forEach((x) => { try { x?.unmount() } catch { /* already gone */ } })
    holder?.remove()
    src?.cleanup?.()
  }
}
