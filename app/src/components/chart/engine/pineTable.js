// app/src/components/chart/engine/pineTable.js: engine 152
//
// ⭐⭐ A PINE SCRIPT'S TABLE, AS LARGE AND AS SPACED AS TRADINGVIEW DRAWS IT (`hist-check-502`, `-512`, `-514`, NYSE:RDDT 1D, 2026-12-24: every rectangle
// and word of its own canvas calls).
//
//   * a line of a cell is its font's size tall, with a third of the size above, below and either side, and the border's width more;
//   * the border runs BETWEEN cells only, over empty addresses too, never round the table; its width takes its room though no colour is named;
//   * the frame is drawn outside the cells and moves nothing; a table stands 10 px from the edge;
//   * a cell with no words is 20 px wide at least and a line tall, and a row or a column no cell was written in is not there at all;
//   * `width` and `height` are per cent of the pane less those two margins, and REPLACE the cell's own size: words that do not fit are cut.
//
// ⚰️ Ours drew the border round the table as well, gave every size of words one padding, and dropped `width`, `height` and rows of empty cells.
import { cssColourOrNone } from './objectColour.js'
import { pineFont, pineTextPx } from './pineDrawings.js'

export const PINE_TABLE_MARGIN = 10
const BLANK_PX = 20
const whole = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(50, Math.round(v)) : 0)
/** Per cent of the pane less its margins, as CSS the browser keeps right through every resize (`cqw`, `cqh`: `objectLayer.js` names the pane). */
const ofPane = (pct, unit, more) => `calc((100${unit} - ${2 * PINE_TABLE_MARGIN}px) * ${pct / 100} + ${more}px)`
const given = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0

/** The rows and columns a cell was written in, in order. @returns `{ rows: number[], cols: number[] }` */
export function writtenGrid(tb) {
  const rows = new Set(), cols = new Set()
  for (const [r, row] of (tb.grid || []).entries()) for (const [c, cell] of (row || []).entries()) if (cell && !cell.covered) { rows.add(r); cols.add(c) }
  const sorted = (s) => [...s].sort((a, b) => a - b)
  return { rows: sorted(rows), cols: sorted(cols) }
}

/** @returns `{ el, cells }` (cells with words or a colour), or null where nothing was written */
export function buildPineTable(tb, doc, place) {
  const { rows, cols } = writtenGrid(tb)
  if (!rows.length) return null
  const border = whole(tb.border_width), line = cssColourOrNone(tb.border_color) || 'transparent'
  const frame = whole(tb.frame_width), frameColour = cssColourOrNone(tb.frame_color)
  const el = doc.createElement('table')
  const put = (node, style) => { for (const [k, v] of Object.entries(style)) node.style[k] = v }
  put(el, { ...place, borderCollapse: 'separate', borderSpacing: '0', tableLayout: 'auto', margin: '0', pointerEvents: 'none',
    background: cssColourOrNone(tb.bgcolor) || 'transparent', ...(frame && frameColour ? { outline: `${frame}px solid ${frameColour}` } : {}) })
  const body = doc.createElement('tbody')
  let cells = 0
  rows.forEach((r) => {
    const tr = doc.createElement('tr')
    cols.forEach((c) => {
      const cell = ((tb.grid || [])[r] || [])[c]
      if (cell && cell.covered) return
      const across = cell && cell.colspan > 1 ? cols.filter((k) => k >= c && k < c + cell.colspan) : [c]
      const down = cell && cell.rowspan > 1 ? rows.filter((k) => k >= r && k < r + cell.rowspan) : [r]
      const right = across[across.length - 1] === cols[cols.length - 1] ? 0 : border
      const under = down[down.length - 1] === rows[rows.length - 1] ? 0 : border
      const td = doc.createElement('td')
      td.setAttribute('data-uct-cell-col', String(c))
      if (across.length > 1) td.colSpan = across.length
      if (down.length > 1) td.rowSpan = down.length
      put(td, { boxSizing: 'border-box', padding: '0', border: '0 solid', ...(right ? { borderRight: `${right}px solid ${line}` } : {}),
        ...(under ? { borderBottom: `${under}px solid ${line}` } : {}), backgroundClip: 'padding-box' })
      tr.appendChild(td)
      if (!cell) { td.setAttribute('data-uct-cell', 'empty'); return }
      const text = cell.text === undefined || cell.text === null ? '' : String(cell.text)
      const px = pineTextPx(cell.text_size) || 14
      const pad = px / 3 + border
      const room = (Math.ceil(text.split('\n').length * px + (2 * px) / 3) - text.split('\n').length * px) / 2 + border
      if (text === '') td.setAttribute('data-uct-cell', 'empty')
      if (text !== '' || cell.bgcolor) cells += 1
      put(td, { padding: `${room}px ${pad}px`, font: pineFont(px, cell), lineHeight: `${px}px`, color: cssColourOrNone(cell.text_color) || '#363A45', whiteSpace: 'pre',
        textAlign: cell.text_halign === 'left' || cell.text_halign === 'right' ? cell.text_halign : 'center',
        verticalAlign: cell.text_valign === 'top' || cell.text_valign === 'bottom' ? cell.text_valign : 'middle',
        ...(cssColourOrNone(cell.bgcolor) ? { backgroundColor: cell.bgcolor } : {}) })
      if (text.trim() === '') { put(td, { minWidth: `${Math.max(BLANK_PX, Math.ceil((2 * px) / 3)) + 2 * border + right}px`, height: `${2 * room + px + under}px` }) }
      // what a merged cell needs beyond its columns and rows goes to the last of them (`hist-check-512`): the others say they want no more than they need
      if (across.length === 1 && c !== cols[cols.length - 1]) put(td, { width: '1px' })
      if (down.length === 1 && r !== rows[rows.length - 1] && text.trim() !== '') put(td, { height: '1px' })
      const wide = given(cell.width) ? ofPane(cell.width, 'cqw', right) : null
      const tall = given(cell.height) ? ofPane(cell.height, 'cqh', under) : null
      if (!wide && !tall) { td.textContent = text; return }
      // a cell of the browser's own grows to its words: these stand in a box as large as the cell, by their own alignment, and are cut at its edge
      const at = { left: 'flex-start', right: 'flex-end' }, holder = doc.createElement('div'), words = doc.createElement('div')
      if (wide) { td.setAttribute('data-uct-cell-width', String(cell.width)); put(td, { width: wide, minWidth: wide, maxWidth: wide }) }
      if (tall) { td.setAttribute('data-uct-cell-height', String(cell.height)); put(td, { height: tall }) }
      put(td, { padding: '0', overflow: 'hidden' })
      put(holder, { boxSizing: 'border-box', display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: `${tall ? 0 : room}px ${pad}px`,
        ...(tall ? { height: '0', minHeight: '100%' } : {}), alignItems: at[cell.text_halign] || 'center', justifyContent: cell.text_valign === 'top' ? 'flex-start' : cell.text_valign === 'bottom' ? 'flex-end' : 'center' })
      put(words, { flex: 'none', ...(tall && cell.text_valign === 'top' ? { paddingTop: `${room}px` } : {}), ...(tall && cell.text_valign === 'bottom' ? { paddingBottom: `${room}px` } : {}) })
      words.textContent = text
      holder.appendChild(words)
      td.appendChild(holder)
    })
    body.appendChild(tr)
  })
  el.appendChild(body)
  return { el, cells }
}
