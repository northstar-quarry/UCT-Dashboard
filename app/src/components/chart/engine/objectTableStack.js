// app/src/components/chart/engine/objectTableStack.js
//
// ─── ⭐ TABLES THAT SHARE A CORNER STACK; THEY DO NOT OVERLAP ────────────────
//
// ⚰️ MEASURED on prod 2026-10-08: two indicators each drawing a table at
// `top_right` (an RSI/EMA table and a position calculator) painted on top of each
// other — every table is `position: absolute` at its corner (`anchorStyle`), and
// each indicator owns its own table layer (`objectLayer.js`), so neither knew the
// other was there. Two tables of ONE program at the same corner collided the same way.
//
// THE RULE. Every table layer on one chart container registers here. After any
// layer's tables change (or its pane / scale moves), the tables of ALL live layers
// are grouped by (pane, position) and offset along the corner's vertical axis by
// the heights of the tables before them — in layer creation order, then the
// program's own table order — so the first table keeps the exact place it had,
// and the next one starts below it (above it, for a bottom corner).
//
// ⛔ NOTHING ELSE MOVES. The renderer (`objectTableDom.buildTable`) and the nine
// anchors (`anchorStyle`) are unchanged; a lone table is written exactly where it
// was. (2027-01-01) One thing more: tables that do not fit in one column stand in the next one (`columnsPlan`).
// Heights are READ (`getBoundingClientRect`, which includes the phone-tier
// fit scale) and only the one offset property is written, and only when it changes.

import { TABLE_MARGIN } from './objectCanvas'

/** Space between two stacked tables, in CSS px. */
export const TABLE_STACK_GAP = 4

const registries = new WeakMap()
let seq = 0

/**
 * Register one layer's table root on its chart container.
 * @param {object} container  the element every layer of this chart appends to
 * @param {{root: object, paneKey: () => string}} entry
 * @returns {() => void}  unregister (and restack the rest)
 */
export function registerTableLayer(container, entry) {
  if (!container) return () => {}
  let reg = registries.get(container)
  if (!reg) { reg = new Set(); registries.set(container, reg) }
  const e = { ...entry, seq: (seq += 1) }
  reg.add(e)
  return () => {
    reg.delete(e)
    restackTables(container)
  }
}

const heightOf = (el) => {
  try {
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null
    if (r && r.height > 0) return r.height
  } catch { /* detached */ }
  return Number(el.offsetHeight) || 0
}

const widthOf = (el) => {
  try {
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null
    if (r && r.width > 0) return r.width
  } catch { /* detached */ }
  return Number(el.offsetWidth) || 0
}

/** ⭐ (2027-01-01, session_seasonal-015) TABLES THAT DO NOT FIT ABOVE EACH OTHER STAND BESIDE EACH OTHER. ⚰️ Two tables of thirty
 *  rows shared a corner: each fitted the chart, the two together did not, and the upper one lost its heading and half its
 *  rows over the top edge. For each table of a corner group, how far along it starts and how far in from its side, or null:
 *  all of them fit in one column, the corner is centred, nothing could be measured, or the chart is too narrow for two. */
export function columnsPlan({ sizes = [], roomH = 0, roomW = 0 }) {
  const total = sizes.reduce((n, s) => n + s.h, 0) + TABLE_STACK_GAP * (sizes.length - 1)
  if (!(roomH > 0) || !(roomW > 0) || sizes.length < 2 || total <= roomH) return null
  const out = []
  let along = 0
  let across = 0
  let widest = 0
  for (const s of sizes) {
    if (along > 0 && along + s.h > roomH) { across += widest + TABLE_STACK_GAP; along = 0; widest = 0 }
    out.push({ along, across })
    along += s.h + TABLE_STACK_GAP
    widest = Math.max(widest, s.w)
  }
  return across > 0 && across + widest <= roomW ? out : null
}

const setIf = (el, prop, value) => {
  if (el.style && el.style[prop] !== value) el.style[prop] = value
}

const verticalOf = (position) => (
  String(position || '').startsWith('top') ? 'top'
    : String(position || '').startsWith('bottom') ? 'bottom' : 'middle')

/** Re-lay every table of every live layer on `container`. Returns the groups (tests). */
export function restackTables(container) {
  const reg = container ? registries.get(container) : null
  if (!reg) return []
  const groups = new Map()
  const roomOf = new Map()
  for (const e of [...reg].sort((a, b) => a.seq - b.seq)) {
    const root = e.root
    if (!root || typeof root.querySelectorAll !== 'function') continue
    const pane = typeof e.paneKey === 'function' ? String(e.paneKey() || '') : ''
    for (const el of root.querySelectorAll('[data-uct-object-table]')) {
      const position = (el.getAttribute && el.getAttribute('data-uct-table-position')) || 'top_right'
      const key = `${pane}|${position}`
      if (!groups.has(key)) {
        groups.set(key, [])
        roomOf.set(key, { roomH: heightOf(root) - 2 * TABLE_MARGIN, roomW: widthOf(root) - 2 * TABLE_MARGIN })
      }
      groups.get(key).push(el)
    }
  }
  const out = []
  for (const [key, els] of groups) {
    const position = key.slice(key.indexOf('|') + 1)
    const v = verticalOf(position)
    const heights = els.map(heightOf)
    if (v === 'middle') {
      // the group is centred as one block; each table is centred on its own slot
      const total = heights.reduce((a, b) => a + b, 0) + TABLE_STACK_GAP * (els.length - 1)
      let start = -total / 2
      els.forEach((el, i) => {
        const centre = Math.round(start + heights[i] / 2)
        setIf(el, 'top', els.length > 1 ? `calc(50% + ${centre}px)` : '50%')
        start += heights[i] + TABLE_STACK_GAP
      })
    } else {
      const side = position.endsWith('_left') ? 'left' : position.endsWith('_right') ? 'right' : null
      const room = side ? roomOf.get(key) : null
      const plan = room && columnsPlan({ sizes: els.map((el, i) => ({ h: heights[i], w: widthOf(el) })), ...room })
      let offset = 0
      els.forEach((el, i) => {
        const margin = Number(el.getAttribute && el.getAttribute('data-uct-table-margin')) || TABLE_MARGIN
        setIf(el, v, `${margin + Math.round(plan ? plan[i].along : offset)}px`)
        // (its distance from the side is written only while it stands in another column, and put back once it does not)
        if (plan && plan[i].across > 0) { setIf(el, side, `${margin + Math.round(plan[i].across)}px`); el.setAttribute('data-uct-table-beside', '') }
        else if (el.hasAttribute && el.hasAttribute('data-uct-table-beside')) { setIf(el, side, `${margin}px`); el.removeAttribute('data-uct-table-beside') }
        offset += heights[i] + TABLE_STACK_GAP
      })
    }
    out.push({ key, count: els.length })
  }
  return out
}
