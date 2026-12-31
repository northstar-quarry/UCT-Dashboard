// app/src/pages/breadth/today/todayCapture.js
//
// Capture one Today card — an intraday chart card or "Today's moves" — as a share-ready PNG (owner 2026-12-02:
// "a really clear PNG … just of that card, that looks really nice"). The card is CLONED off-screen inside its own
// parent (so the page's --br-* roles, the card's own up / down colors and the theme fonts all resolve exactly as on
// screen), stripped of its controls and hover marks, framed on the page color with a little air around it, and given a
// slim brand line under it. The live card is never touched.
//
// ⛔ LAZY: loaded with import('./todayCapture') when a capture opens; modern-screenshot comes with it.

import { brandLine, cardShadow, frameStyles, isDark, pageBehind, pictureStamp, set, sharerOf, sharerTag, upDownOf } from '../../charts/share/pictureFrame'
import { shotScale, SHOT_STYLE_PROPS, boardBackground, copyPng, downloadBlob } from '../../charts/workspaceShot'

export { copyPng, downloadBlob }

const BLANK_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const STYLE_PROPS = Object.freeze([...SHOT_STYLE_PROPS, 'content'])

const slug = s => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'card'

/** `uct-breadth-<what>-<YYYY-MM-DD>.png` */
export function cardFilename(what, date, when = new Date()) {
  const p = n => String(n).padStart(2, '0')
  const d = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : `${when.getFullYear()}-${p(when.getMonth() + 1)}-${p(when.getDate())}`
  return `uct-breadth-${slug(what)}-${d}.png`
}

/** What a shared picture must not carry: controls, popovers, the cursor, the hover / linked marks. */
export function cleanClone(clone) {
  clone.querySelectorAll('[data-snapshot-skip], [role="tooltip"], [role="menu"], [role="dialog"], [data-default]').forEach(n => n.remove())
  clone.querySelectorAll('[data-testid="panel-cursor"]').forEach(n => n.remove())
  // marks drawn only for a shared picture (e.g. "Prior" over the prior close)
  clone.querySelectorAll('[data-capture-only]').forEach(n => n.style.setProperty('display', 'inline'))
  // the cursor's time pill (aria-hidden, after the cursor) and every other aria-hidden overlay group in the plot
  clone.querySelectorAll('svg g[aria-hidden="true"]').forEach(n => { if (n.querySelector('rect') && n.querySelector('text')) n.remove() })
  ;[clone, ...clone.querySelectorAll('[data-highlight]')].forEach(n => n.removeAttribute('data-highlight'))
  clone.removeAttribute('id')
  renameIds(clone)
  return clone
}

const REF_ATTRS = ['clip-path', 'fill', 'stroke', 'mask', 'filter', 'marker-start', 'marker-mid', 'marker-end', 'style', 'href', 'xlink:href']

/**
 * The chart's up / down split (clipPath) and its fading fills (linearGradient) are found BY ID: removing the ids drew
 * the line twice, unclipped, with no fill (owner 2026-12-02). So every id in the copy gets a fresh, unique name and every
 * `url(#…)` / `#…` reference inside the copy follows it — never clashing with the live card's own ids.
 */
let shotSeq = 0
export function renameIds(root) {
  const tag = `shot${++shotSeq}`
  const map = new Map()
  root.querySelectorAll('[id]').forEach(n => {
    const next = `${n.id}-${tag}`
    map.set(n.id, next)
    n.id = next
  })
  if (!map.size) return root
  const swap = v => v.replace(/url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g, (m, q, id) => (map.has(id) ? `url(#${map.get(id)})` : m))
  ;[root, ...root.querySelectorAll('*')].forEach(n => {
    for (const a of REF_ATTRS) {
      const v = n.getAttribute?.(a)
      if (!v) continue
      if ((a === 'href' || a === 'xlink:href') && v.startsWith('#')) { if (map.has(v.slice(1))) n.setAttribute(a, `#${map.get(v.slice(1))}`) } else if (v.includes('url(')) n.setAttribute(a, swap(v))
    }
  })
  return root
}

/**
 * A CSS subgrid (Today's moves rows share the list's columns) cannot be rebuilt off-screen by the renderer: every row
 * collapsed into one column (owner 2026-12-02). So, measured on the LIVE card, each subgrid row in the copy gets the
 * parent's columns as fixed pixel widths, and each cell its column number (from its named area). Runs on the fresh copy
 * BEFORE anything is removed from it, so the live and copied trees still line up node for node.
 */
export function freezeSubgrids(live, copy, cs = n => getComputedStyle(n)) {
  const L = [live, ...live.querySelectorAll('*')]
  const C = [copy, ...copy.querySelectorAll('*')]
  if (L.length !== C.length) return copy
  L.forEach((n, i) => {
    let st
    try { st = cs(n) } catch { return }
    if (!/^subgrid/.test(String(st.gridTemplateColumns || '').trim())) return
    let parentCols = ''
    try { parentCols = cs(n.parentElement).gridTemplateColumns } catch { /* detached */ }
    if (!parentCols || /subgrid/.test(parentCols)) return
    const areas = String(st.gridTemplateAreas || '').replace(/"/g, ' ').trim().split(/\s+/).filter(Boolean)
    const row = C[i]
    // a subgrid's own padding is taken out of its first and last tracks; frozen, the row keeps its padding, so the
    // edge tracks shrink by it
    const tracks = parentCols.trim().split(/\s+/)
    const pl = parseFloat(st.paddingLeft) || 0, pr = parseFloat(st.paddingRight) || 0
    if (tracks.every(t => /px$/.test(t))) {
      tracks[0] = `${Math.max(0, parseFloat(tracks[0]) - pl)}px`
      tracks[tracks.length - 1] = `${Math.max(0, parseFloat(tracks[tracks.length - 1]) - pr)}px`
    }
    row.style.gridTemplateColumns = tracks.join(' ')
    row.style.gridTemplateAreas = 'none'
    row.style.columnGap = (() => { try { return cs(n.parentElement).columnGap } catch { return '' } })() || row.style.columnGap
    Array.from(n.children).forEach((child, k) => {
      let name = ''
      try { name = String(cs(child).gridColumnStart || '') } catch { /* skip */ }
      const at = areas.indexOf(name)
      const target = row.children[k]
      if (target && at >= 0) { target.style.gridColumn = String(at + 1); target.style.gridRow = '1' }
    })
  })
  return copy
}

/** The member, in the card's top right corner. Where the card has words of its own there, a row over them is made. */
function placeSharer(clone, tag, holder) {
  set(tag, { position: 'absolute', top: '11px', right: '16px' })
  clone.appendChild(tag)
  const t = tag.getBoundingClientRect()
  const hit = [...clone.querySelectorAll('*')].some(n => {
    if (tag.contains(n) || (n.childElementCount && n.tagName !== 'svg') || !(n.textContent.trim() || n.tagName === 'svg')) return false
    const r = n.getBoundingClientRect()
    return r.width > 0 && r.right > t.left - 10 && r.left < t.right && r.bottom > t.top && r.top < t.bottom
  })
  if (!hit) return
  // over the card instead, on the frame, on the card's own right edge
  set(tag, { position: 'static', 'align-self': 'flex-end', 'margin-right': '18px' })
  holder.insertBefore(tag, clone)
}

/** Build the off-screen frame: page color, the cleaned card at its on-screen width, and the brand line. */
/**
 * `fit` (a list card like Today's moves): the copy's height follows its rows instead of the live box. A card that sits
 * flat inside a panel (the rail drops its background and corners) is drawn as a floating card again, like the charts.
 */
export function buildCardClone(el, { brand = true, now = new Date(), fit = false, sharer = null, cs = n => getComputedStyle(n) } = {}) {
  const rect = el.getBoundingClientRect()
  const clone = cleanClone(freezeSubgrids(el, el.cloneNode(true)))
  clone.style.width = `${Math.ceil(rect.width)}px`
  clone.style.height = fit ? 'auto' : `${Math.ceil(rect.height)}px`
  let flat = false
  let surface = ''
  try {
    surface = String(cs(el).getPropertyValue?.('--bg-surface') || '').trim()
    const bgc = String(cs(el).backgroundColor || '')
    flat = !bgc || bgc === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(bgc)
  } catch { /* detached */ }
  if (flat) {
    clone.style.setProperty('background-color', surface || 'var(--bg-surface)')   // the theme's card surface, resolved
    clone.style.setProperty('border-radius', '14px')
    clone.style.setProperty('border', '0')
  }
  clone.style.margin = '0'
  clone.style.position = 'relative'

  // the PAGE color, not the card's container: the rail panel is the card's own color, which hid the card's edge
  // and put the brand line visually inside it (owner 2026-12-02)
  const bg = boardBackground(el.closest?.('[data-testid="today-tab"]') || el.parentElement || el)
  const surfaceNow = flat ? surface || bg : String(cs(el).backgroundColor || '') || bg
  const behind = pageBehind(surfaceNow, bg)
  const holder = document.createElement('div')
  holder.setAttribute('aria-hidden', 'true')
  holder.setAttribute('data-today-capture', '')
  set(holder, frameStyles(behind, upDownOf(el)))   // (a sibling rule, the rail's hairline, must not reach the frame: it sets them all)
  set(clone, { 'border-radius': '16px', border: `1px solid ${isDark(surfaceNow) ? 'rgba(248, 247, 243, 0.10)' : 'rgba(21, 23, 27, 0.12)'}`, 'box-shadow': cardShadow(behind.dark), 'box-sizing': 'border-box' })
  holder.appendChild(clone)
  let markRoot = null
  if (brand) {
    // the same line on every card (owner 2026-12-30): the card names itself, and the time is when the picture was taken
    const line = brandLine(document, { label: 'Breadth', stamp: pictureStamp(now), dark: behind.dark })
    markRoot = line.root
    holder.appendChild(line.strip)
  }
  ;(el.parentElement || document.body).appendChild(holder)
  if (sharer) placeSharer(clone, sharerTag(document, sharer, isDark(surfaceNow) ? '#f8f7f3' : '#15171b'), holder)
  return { holder, background: bg, markRoot }
}

/** Capture `el` (a card) → { blob, width, height, filename }. */
export async function captureCard(el, { filename = 'uct-breadth-card.png', fit = false, user = null } = {}) {
  if (!el || typeof el.getBoundingClientRect !== 'function') throw new Error('nothing to capture')
  const asked = sharerOf(user)
  const lib = await import('modern-screenshot')
  const sharer = await asked
  const { holder, background, markRoot } = buildCardClone(el, { fit, sharer })
  try {
    const r = holder.getBoundingClientRect()
    const width = Math.ceil(r.width)
    const height = Math.ceil(r.height)
    if (!(width > 0 && height > 0)) throw new Error('the card has no size')
    // at least twice the pixels, so it stays crisp in a chat or on a phone
    const scale = Math.max(2, shotScale(width, height))
    const blob = await lib.domToBlob(holder, {
      type: 'image/png', width, height, scale, dpi: 96 * scale, backgroundColor: background, style: { position: 'static', left: '0', zIndex: 'auto' },
      includeStyleProperties: STYLE_PROPS, timeout: 10000, fetch: { placeholderImage: BLANK_PNG },
    })
    if (!blob || !blob.size) throw new Error('empty capture')
    return { blob, width: Math.round(width * scale), height: Math.round(height * scale), filename }
  } finally {
    try { markRoot?.unmount() } catch { /* already gone */ }
    holder.remove()
  }
}
