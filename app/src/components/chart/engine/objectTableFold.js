// app/src/components/chart/engine/objectTableFold.js
//
// (2026-12-30) A TABLE TALLER THAN ITS CHART STANDS IN BLOCKS SIDE BY SIDE. A board of 40 symbols is 750 px of rows; on a
// 400 px chart its first eighteen were cut off above the pane and nothing said so. Its rows now stand in as many blocks as
// it takes (up to four, and only as many as the chart is wide enough for), the header over each. Where even that is not
// enough, the last line says how many rows are not shown.
//
// ⛔ UCT'S OWN TABLES ONLY (a formula's or a program's, `data-uct-table-name`): a pasted Pine script's stands as
// TradingView stands it. ⛔ Never one with a cell merged down across rows: a block would cut it in two.
// Folding moves the cells the table already has; nothing the program wrote is changed, and unfolding puts them back.
import { TABLE_MARGIN as TABLE_MARGIN_EDGE } from './objectCanvas.js'

const MOST_BLOCKS = 4
const BLOCK_GAP_PX = 18
const NUMBER = /^[+\-−$]*[\d.,]+\s*[%xKMBT]?$/i
const NONE = /^[-–—\s]*$/
const originals = new WeakMap()                 // table -> the rows it was built with, each with its cells

/** Is the first row a header: a word over a column whose other rows are numbers? */
export function headerFirst(texts) {
  const [first, ...rest] = texts
  if (!first || rest.length < 2) return false
  return first.some((t, c) => !NONE.test(t) && !NUMBER.test(t)
    && rest.filter((r) => NUMBER.test(String(r[c] ?? ''))).length * 2 > rest.length)
}

/** How a table of these sizes stands in this room: `{blocks, per, shown}` (`per` rows to a block, header apart), or null:
 *  it fits as it is, or it could not be measured. */
export function foldPlan({ rowHeights = [], headed = false, height = 0, width = 0, roomH = 0, roomW = 0 }) {
  if (!(height > 0) || !(width > 0) || !(roomH > 0) || height <= roomH) return null
  const body = headed ? rowHeights.slice(1) : rowHeights
  const row = Math.max(0, ...body)
  if (!(row > 0)) return null
  const around = height - rowHeights.reduce((a, b) => a + b, 0) + (headed ? rowHeights[0] : 0)
  const per = Math.max(1, Math.floor((roomH - around) / row))
  const wide = Math.max(1, Math.min(MOST_BLOCKS, Math.floor((roomW + BLOCK_GAP_PX) / (width + BLOCK_GAP_PX))))
  const blocks = Math.min(wide, Math.ceil(body.length / per))
  if (per * blocks >= body.length) return { blocks, per: Math.ceil(body.length / blocks), shown: body.length }
  const less = Math.max(1, per - 1)              // a line for the sentence that says so
  return { blocks, per: less, shown: Math.min(body.length, less * blocks) }
}

const spanOf = (cells) => cells.reduce((n, td) => n + (Number(td.colSpan) || 1), 0)
const pad = (doc, span) => {
  const td = doc.createElement('td')
  td.setAttribute('data-uct-cell', 'empty')
  td.colSpan = span
  Object.assign(td.style, { padding: '0', width: '0', fontSize: '0' })
  return td
}

/** Stand `el` as `plan` says; null puts its own rows back. */
export function foldTable(el, plan) {
  const body = el.querySelector('tbody')
  if (!body) return
  const doc = el.ownerDocument
  const held = originals.get(el) || [...body.children].map((tr) => ({ tr, cells: [...tr.children] }))
  if (!plan && !el.hasAttribute('data-uct-table-folded')) return
  originals.set(el, held)
  body.replaceChildren()
  for (const { tr, cells } of held) tr.replaceChildren(...cells)
  for (const { cells } of held) for (const td of cells) td.style.paddingLeft = td.dataset.uctFoldLeft ?? td.style.paddingLeft
  if (!plan) {
    body.append(...held.map((r) => r.tr))
    el.removeAttribute('data-uct-table-folded')
    return
  }
  const { blocks, per, shown, headed } = plan
  const columns = Math.max(...held.map((r) => spanOf(r.cells)))
  const rows = headed ? held.slice(1) : held
  const apart = (cells) => {                     // the space between two blocks is the first cell's own
    const td = cells[0]
    if (td) {
      td.dataset.uctFoldLeft ??= td.style.paddingLeft
      td.style.paddingLeft = `${(parseFloat(td.style.paddingLeft) || 0) + BLOCK_GAP_PX}px`
    }
    return cells
  }
  const filled = (cells) => { const n = columns - spanOf(cells); return n > 0 ? [...cells, pad(doc, n)] : [...cells] }
  if (headed) {
    const { tr, cells } = held[0]
    const all = filled(cells)
    for (let b = 1; b < blocks; b += 1) all.push(...apart(filled(cells.map((td) => td.cloneNode(true)))))
    tr.replaceChildren(...all)
    body.append(tr)
  }
  for (let i = 0; i < per; i += 1) {
    const { tr, cells } = rows[i]
    const all = filled(cells)
    for (let b = 1; b < blocks; b += 1) {
      const next = rows[b * per + i]
      if (next && b * per + i < shown) all.push(...apart(filled(next.cells)))
      else all.push(pad(doc, columns))
    }
    tr.replaceChildren(...all)
    body.append(tr)
  }
  if (shown < rows.length) {
    const like = held[held.length - 1].cells.find((td) => !td.hasAttribute('data-uct-cell'))
    const tr = doc.createElement('tr')
    const td = doc.createElement('td')
    td.colSpan = columns * blocks
    td.textContent = `${rows.length - shown} more rows: make the chart bigger to see them`
    if (like) td.style.cssText = like.style.cssText
    Object.assign(td.style, { textAlign: 'left', whiteSpace: 'normal', opacity: '0.75' })
    tr.append(td)
    body.append(tr)
  }
  el.setAttribute('data-uct-table-folded', `${blocks}:${shown}/${rows.length}`)
}

/** Fold every one of UCT's own tables under `root` that is taller than `roomH`, and unfold one that no longer is. */
export function foldTall(root, roomH, roomW) {
  if (!root || typeof root.querySelectorAll !== 'function') return
  for (const el of root.querySelectorAll('[data-uct-object-table][data-uct-table-name]')) {
    if (typeof el.querySelector !== 'function') continue
    foldTable(el, null)
    const rows = [...el.querySelectorAll('tr')]
    if (rows.length < 3 || rows.some((tr) => [...tr.children].some((td) => td.rowSpan > 1))) continue
    const headed = headerFirst(rows.map((tr) => [...tr.children].map((td) => td.textContent.trim())))
    const plan = foldPlan({ rowHeights: rows.map((tr) => tr.offsetHeight), headed, height: el.offsetHeight, width: el.offsetWidth,
      roomH: roomH - 2 * TABLE_MARGIN_EDGE, roomW })
    if (plan) foldTable(el, { ...plan, headed })
  }
}
