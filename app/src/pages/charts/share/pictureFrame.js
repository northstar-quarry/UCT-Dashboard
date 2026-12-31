// app/src/pages/charts/share/pictureFrame.js
//
// The ONE frame of every shared picture (owner 2026-12-30: "for all the graphics I want them to all look the same"): a
// widget, a chart (widgetPicture.js) and a Breadth card (breadth/today/todayCapture.js) are the same page color with the
// same faint corners in its theme's up and down colors, and the same bottom line. What is inside the card is all that changes.
//
// The bottom line: the UCT compass, "UCT Intelligence · what it is", and when. The card's top right corner: a member who
// has BOTH a name on their account and a profile photo; one without either is not named at all (never an email, never
// initials).

import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import UTMark from '../../../components/brand/UTMark'
import { luminance, parseColor } from '../../../utils/dividerColor'

export const FRAME = 26     // the page color around the card
const INSET = 8              // the bottom line starts and ends just inside the card's edges (its rounded corners)
const MARK = 21
const PHOTO = 26

/** Each declaration on its own, so one value a renderer cannot parse never drops the rest. */
export const set = (el, decls, important = false) => {
  for (const [k, v] of Object.entries(decls)) if (v != null) el.style.setProperty(k, String(v), important ? 'important' : '')
  return el
}
export const make = (doc, tag, decls, text) => { const n = set(doc.createElement(tag), decls); if (text != null) n.textContent = text; return n }

// A picture is seen away from the app, on a surface the member's own widget settings may have made light or dark whatever the
// theme is: so its words take one of two fixed inks, by how light that surface really is. Every other shade is made from them.
const INKS = { dark: 'var(--paper-surface)', light: 'var(--paper-text-heading)' }
export const inkOn = (dark) => (dark ? INKS.dark : INKS.light)
export const faint = (ink, percent) => `color-mix(in srgb, ${ink} ${percent}%, transparent)`
/** The thin edge round a card. */
export const edgeOn = (dark) => `1px solid ${faint(inkOn(dark), dark ? 10 : 12)}`

export const isDark = (color) => { const rgb = parseColor(color); return rgb ? luminance(rgb) <= 0.5 : true }

/** The page behind the card: never the card's own color, or the card's edge is lost. */
export function pageBehind(surface, page) {
  if (surface !== page) return { bg: page, dark: isDark(page) }
  const dark = isDark(surface)
  return { bg: `color-mix(in srgb, ${surface} ${dark ? 60 : 92}%, var(--paper-text-bright))`, dark }
}

// Each widget names its own up / down (its settings, or the theme it follows); the app theme's own come last.
const NAMES = ['wl', 'tt', 'nh', 'flow', 'txn', 'news', 'dock', 'prof', 'fw', 'li', 'bw', 'br']

/** The up and down colors `el` draws with, resolved: its widget's settings, else the theme's. */
export function upDownOf(el) {
  const read = (side, base) => {
    const probe = make(el.ownerDocument, 'span', { position: 'absolute', visibility: 'hidden', color: NAMES.reduceRight((rest, n) => `var(--${n}-${side}, ${rest})`, `var(--${base})`) })
    el.appendChild(probe)
    const c = getComputedStyle(probe).color
    probe.remove()
    return parseColor(c) ? c : null
  }
  return { up: read('up', 'gain') || 'var(--gain)', down: read('down', 'loss') || 'var(--loss)' }
}

/** How much `parent` shrinks or enlarges what is put in it (Widget settings, Text size: Small is CSS `zoom: 0.9`). Measured,
 *  so it is right in every browser. ⛔ A picture is drawn at its own size: under a zoom a box is MEASURED zoomed and drawn
 *  whole, and the right and bottom tenth of it was cut off (owner 2026-12-31, a member on Text size Small). */
export function zoomIn(parent) {
  const probe = make(parent.ownerDocument, 'div', { position: 'absolute', visibility: 'hidden', width: '1000px', height: 0, 'min-width': '1000px', 'max-width': 'none', padding: 0, border: 0 })
  parent.appendChild(probe)
  const z = probe.getBoundingClientRect().width / 1000
  probe.remove()
  return z > 0.2 && z < 5 && Math.abs(z - 1) > 0.002 ? z : 1
}

/** Put the frame in `parent` (its widget's colors reach it there) with the parent's zoom undone. → that zoom */
export function placeFrame(holder, parent) {
  const z = zoomIn(parent)
  if (z !== 1) set(holder, { zoom: 1 / z })
  parent.appendChild(holder)
  return z
}

/** The placed frame's size in whole pixels. (Undoing a zoom leaves a hair over: that is not another pixel.) */
export function frameSize(holder) {
  const r = holder.getBoundingClientRect()
  return { width: Math.ceil(r.width - 0.02), height: Math.ceil(r.height - 0.02) }
}
/** What the copy that is drawn wears in place of its off-screen spot and its undone zoom. */
export const DRAWN = Object.freeze({ position: 'static', left: '0', zIndex: 'auto', zoom: '1' })

/** The frame's own styles: the page, with the widget's up color faint in one corner and its down color in the other. A
 *  deep color reads weaker than a bright one at one strength, so it is given a little more. */
export function frameStyles({ bg, dark }, { up, down }) {
  const glow = (at, color) => {
    const rgb = parseColor(color)
    const share = dark ? 24 - 9 * Math.min(1, (rgb ? luminance(rgb) : 0.3) * 1.6) : 13
    return `radial-gradient(75% 95% at ${at}, color-mix(in srgb, ${color} ${share.toFixed(1)}%, transparent), color-mix(in srgb, ${color} ${(share * 0.4).toFixed(1)}%, transparent) 38%, transparent 74%)`
  }
  return {
    position: 'fixed', left: '-100000px', top: 0, 'z-index': -1, 'pointer-events': 'none', contain: 'none', 'box-sizing': 'border-box',
    display: 'flex', 'flex-direction': 'column', gap: '13px', width: 'max-content', height: 'auto', 'max-width': 'none', 'max-height': 'none',
    padding: `${FRAME}px ${FRAME}px 13px`, margin: 0, border: 0, 'border-radius': 0, overflow: 'visible', zoom: 1,
    'font-family': 'var(--font-sans)', 'line-height': 1.3, 'letter-spacing': 'normal', 'text-align': 'left',
    'background-color': bg,
    'background-image': `${glow('0% 0%', up)}, ${glow('100% 100%', down)}`,
  }
}

export const cardShadow = (dark) => (dark ? '0 18px 44px rgba(0, 0, 0, 0.45)' : `0 14px 34px ${faint(INKS.light, 14)}`)

// The lines on the frame, lettered like the card's own rows: the first word as a ticker, the rest as the cells beside it.
// Above the card (z-index), whose shadow would otherwise fall on the words and gray them.
const LINE = { position: 'relative', 'z-index': 1, display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', gap: '24px', 'white-space': 'pre', padding: `0 ${INSET}px`, height: `${MARK}px`, 'box-sizing': 'border-box', 'font-family': 'var(--font-sans)', 'font-size': '14px', 'line-height': '18px', 'font-weight': 500, 'letter-spacing': 'normal', 'font-variant-numeric': 'tabular-nums' }
const lineInk = (dark) => { const ink = inkOn(dark); return { ink, dim: faint(ink, dark ? 90 : 84) } }

/** A chart's top line, the bottom line's twin over the card: logo, ticker · company · timeframe, and the member. It never
 *  widens the picture: on a narrow one the company's name gives way. */
export function topLine(doc, { logo = null, title = '', name = '', note = '', dark = true, sharer = null }) {
  const { ink, dim } = lineInk(dark)
  const strip = make(doc, 'div', { ...LINE, color: dim, width: 0, 'min-width': '100%' })
  strip.setAttribute('data-capture-top', '')
  const left = make(doc, 'div', { display: 'flex', 'align-items': 'center', 'min-width': 0 })
  if (logo) { set(logo, { flex: 'none', 'margin-right': '8px' }); left.appendChild(logo) }
  left.appendChild(make(doc, 'b', { 'font-weight': 700, color: ink, flex: 'none' }, title))
  if (name && name !== title) left.appendChild(make(doc, 'span', { 'min-width': 0, overflow: 'hidden', 'text-overflow': 'ellipsis' }, `  ·  ${name}`))
  if (note) left.appendChild(make(doc, 'span', { flex: 'none' }, `  ·  ${note}`))
  strip.appendChild(left)
  if (sharer) strip.appendChild(sharerTag(doc, sharer, ink))
  return strip
}
export const LINE_MARK = MARK

/** When the picture was taken, on every one: "Dec 30, 2026 · 2:13 PM ET". Never the session it shows (owner 2026-12-30). */
export function pictureStamp(when = new Date()) {
  const f = (o) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', ...o }).format(when)
  return `${f({ month: 'short', day: 'numeric', year: 'numeric' })} · ${f({ hour: 'numeric', minute: '2-digit' }).replace(/\u202f/g, ' ')} ET`
}

/** The bottom line, one thin row: compass, "UCT Intelligence · <label>", and when. → { strip, root } (unmount `root` after) */
export function brandLine(doc, { label = '', stamp = '', dark = true }) {
  const { ink, dim } = lineInk(dark)
  const strip = make(doc, 'div', { ...LINE, color: dim })
  strip.setAttribute('data-capture-brand', '')
  const left = make(doc, 'div', { display: 'flex', 'align-items': 'center' })
  const mark = make(doc, 'span', { display: 'inline-flex', width: `${MARK}px`, height: `${MARK}px`, 'margin-right': '8px', flex: 'none' })
  mark.setAttribute('data-capture-mark', '')
  left.append(mark, make(doc, 'b', { 'font-weight': 700, color: ink }, 'UCT Intelligence'))
  if (label) left.appendChild(make(doc, 'span', { 'white-space': 'pre' }, `  ·  ${label}`))
  strip.append(left, make(doc, 'span', {}, stamp.replace(/ · /g, '  ·  ')))
  let root = null
  try { root = createRoot(mark); flushSync(() => root.render(createElement(UTMark, { size: MARK }))) } catch { root = null /* the words stand alone */ }
  return { strip, root }
}

/** Whose picture it is, for the card's top right corner: name, then photo. */
export function sharerTag(doc, sharer, ink) {
  const tag = make(doc, 'div', { display: 'flex', 'align-items': 'center', gap: '9px', 'white-space': 'nowrap', flex: 'none', 'font-family': 'var(--font-sans)', 'font-size': '13px', 'line-height': '18px', 'font-weight': 600, 'letter-spacing': 'normal', color: ink })
  tag.setAttribute('data-capture-sharer', '')
  tag.appendChild(make(doc, 'span', {}, sharer.name))
  const photo = make(doc, 'img', { width: `${PHOTO}px`, height: `${PHOTO}px`, 'border-radius': '50%', 'object-fit': 'cover', flex: 'none', display: 'block' })
  photo.alt = ''
  photo.src = sharer.photo
  tag.appendChild(photo)
  return tag
}

/** Who the picture is from: { name, photo } only when the account has a name AND an uploaded photo; else null. The route
 *  answers a see-through placeholder (not webp) for no photo. Asked again each time, so a new photo shows at once. */
export async function sharerOf(user, ms = 3000) {
  const name = String(user?.display_name || '').trim()
  if (!name || !user?.id) return null
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), ms)
  try {
    const r = await fetch(`/api/auth/avatar/${encodeURIComponent(user.id)}`, { cache: 'no-cache', signal: stop.signal })
    if (!r.ok || !(r.headers.get('content-type') || '').includes('webp')) return null
    const blob = await r.blob()
    const photo = await new Promise((resolve, reject) => {
      const f = new FileReader()
      f.onload = () => resolve(f.result); f.onerror = reject
      f.readAsDataURL(blob)
    })
    return { name: name.length > 28 ? `${name.slice(0, 27).trimEnd()}…` : name, photo }
  } catch { return null } finally { clearTimeout(timer) }
}
