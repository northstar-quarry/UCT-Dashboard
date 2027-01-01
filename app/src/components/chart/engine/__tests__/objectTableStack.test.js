// Stabilization 2 — tables that share a corner STACK, and stay inside their pane.
//
// ⚰️ Measured on prod 2026-10-08: an RSI/EMA table and a position calculator, two
// indicators at `top_right`, painted on top of each other; a calculator in its own
// pane put `bottom_left` over two other panes. Driven through real object layers
// (`createObjectLayer`) on one container, as the chart does.
// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { createObjectLayer } from '../objectLayer'
import { TABLE_MARGIN } from '../objectCanvas'
import { TABLE_STACK_GAP, restackTables } from '../objectTableStack'

const H = { a: 40, b: 60, c: 25 } // rendered heights, by first cell text

/** jsdom lays nothing out: report each table's height from its first cell. */
const measure = (root) => {
  for (const el of root.querySelectorAll('[data-uct-object-table]')) {
    const h = H[el.textContent.trim()[0]] || 10
    el.getBoundingClientRect = () => ({ height: h, width: 100, top: 0, left: 0 })
  }
}

const cells = (text) => [{ col: 0, row: 0, text, text_color: '#fff', text_size: 'normal' }]
const state = (...tables) => ({ lines: [], labels: [], boxes: [], fills: [], tables })

function mount(container, id, pane = null, mainPane = null) {
  const frames = []
  const layer = createObjectLayer({
    instanceId: id, container, doc: document, insets: { top: 30 },
    raf: (cb) => { frames.push(cb); return frames.length }, cancel: () => {},
    mapping: () => ({ width: 800, height: 600, rightInset: 60, timeToX: () => 0, priceToY: () => 0, pane, mainPane }),
  })
  return { layer, flush: () => frames.splice(0).forEach((f) => f()) }
}

const topOf = (container, text) => [...container.querySelectorAll('[data-uct-object-table]')]
  .find((el) => el.textContent.trim().startsWith(text)).style

afterEach(() => { document.body.innerHTML = '' })

describe('two indicators, one corner', () => {
  it('the first table keeps its place; the second starts below it (top) — across layers', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const one = mount(container, 'i1')
    const two = mount(container, 'i2')
    one.layer.set(state({ id: 1, position: 'top_right', cells: cells('a RSI') }), 's1')
    two.layer.set(state({ id: 1, position: 'top_right', cells: cells('b Calc') }), 's1')
    container.querySelectorAll('[data-uct-table-layer]').forEach(measure)
    restackTables(container)
    expect(topOf(container, 'a').top).toBe(`${TABLE_MARGIN}px`)
    expect(topOf(container, 'b').top).toBe(`${TABLE_MARGIN + H.a + TABLE_STACK_GAP}px`)
  })

  it('bottom corners stack upward; different corners are independent', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const one = mount(container, 'i1')
    const two = mount(container, 'i2')
    one.layer.set(state({ id: 1, position: 'bottom_left', cells: cells('a') },
      { id: 2, position: 'top_left', cells: cells('c') }), 's1')
    two.layer.set(state({ id: 1, position: 'bottom_left', cells: cells('b') }), 's1')
    container.querySelectorAll('[data-uct-table-layer]').forEach(measure)
    restackTables(container)
    expect(topOf(container, 'a').bottom).toBe(`${TABLE_MARGIN}px`)
    expect(topOf(container, 'b').bottom).toBe(`${TABLE_MARGIN + H.a + TABLE_STACK_GAP}px`)
    expect(topOf(container, 'c').top).toBe(`${TABLE_MARGIN}px`)
  })

  it('two tables of ONE program at one corner stack too', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const one = mount(container, 'i1')
    one.layer.set(state({ id: 1, position: 'top_left', cells: cells('a') },
      { id: 2, position: 'top_left', cells: cells('b') }), 's1')
    container.querySelectorAll('[data-uct-table-layer]').forEach(measure)
    restackTables(container)
    expect(topOf(container, 'b').top).toBe(`${TABLE_MARGIN + H.a + TABLE_STACK_GAP}px`)
  })

  it('removing the first indicator moves the second back to the corner', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const one = mount(container, 'i1')
    const two = mount(container, 'i2')
    one.layer.set(state({ id: 1, position: 'top_right', cells: cells('a') }), 's1')
    two.layer.set(state({ id: 1, position: 'top_right', cells: cells('b') }), 's1')
    container.querySelectorAll('[data-uct-table-layer]').forEach(measure)
    restackTables(container)
    one.layer.clear()
    expect(topOf(container, 'b').top).toBe(`${TABLE_MARGIN}px`)
  })

  it('a lone table is exactly where it always was', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    mount(container, 'i1').layer.set(state({ id: 1, position: 'middle_center', cells: cells('a') }), 's1')
    expect(topOf(container, 'a').top).toBe('50%')
  })
})

describe('a table stays in its indicator\'s pane', () => {
  it('the layer is inset to the reported pane; tables in different panes do not stack together', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const price = mount(container, 'p', { top: 0, height: 300 })
    const calc = mount(container, 'c', { top: 400, height: 150 })
    price.layer.set(state({ id: 1, position: 'bottom_left', cells: cells('a') }), 's1')
    calc.layer.set(state({ id: 1, position: 'bottom_left', cells: cells('b') }), 's1')
    price.flush(); calc.flush()
    const roots = [...container.querySelectorAll('[data-uct-table-layer]')]
    roots.forEach(measure)
    restackTables(container)
    const [pr, cr] = roots
    expect(pr.style.top).toBe('30px')            // the toolbar inset still applies in the top pane
    expect(pr.style.bottom).toBe('300px')        // 600 − (0 + 300)
    expect(cr.style.top).toBe('400px')
    expect(cr.style.bottom).toBe('50px')         // 600 − (400 + 150)
    // each is the only table at its pane's corner → both at the margin
    expect(topOf(container, 'a').bottom).toBe(`${TABLE_MARGIN}px`)
    expect(topOf(container, 'b').bottom).toBe(`${TABLE_MARGIN}px`)
  })

  it('no pane reported → the whole container, as before', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const h = mount(container, 'x')
    h.layer.set(state({ id: 1, position: 'top_right', cells: cells('a') }), 's1')
    h.flush()
    const root = container.querySelector('[data-uct-table-layer]')
    expect(root.style.top).toBe('30px')
    expect(root.style.bottom).toBe('0px')
  })

  it('⚰️ PROD 2026-10-08: a pane too SHORT for the tables falls back to the price pane (never clipped below the chart)', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    // a calculator: its own pane is a 25px strip at the bottom, its table is 143px tall
    const calc = mount(container, 'c', { top: 560, height: 25 }, { top: 0, height: 400 })
    calc.layer.set(state({ id: 1, position: 'top_left', cells: cells('b') }), 's1')
    const root = container.querySelector('[data-uct-table-layer]')
    root.querySelectorAll('[data-uct-object-table]').forEach((el) => {
      el.getBoundingClientRect = () => ({ height: 143, width: 150, top: 0, left: 0 })
    })
    calc.flush()
    expect(root.style.top).toBe('30px')      // the price pane (toolbar inset), not 560px
    expect(root.style.bottom).toBe('200px')  // 600 − (0 + 400)
  })

  it('a table that FITS its own pane stays in it', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const calc = mount(container, 'c', { top: 400, height: 180 }, { top: 0, height: 380 })
    calc.layer.set(state({ id: 1, position: 'top_left', cells: cells('b') }), 's1')
    const root = container.querySelector('[data-uct-table-layer]')
    root.querySelectorAll('[data-uct-object-table]').forEach((el) => {
      el.getBoundingClientRect = () => ({ height: 143, width: 150, top: 0, left: 0 })
    })
    calc.flush()
    expect(root.style.top).toBe('400px')
  })
})

// ⭐⭐ (2026-12-19, dev asks M031, J028, M017: "a bottom-left table is drawn over the chart's own range buttons (3M/6M/YTD)")
describe('a named table and the chart\'s own controls', () => {
  const rangeBar = { left: 8, top: 566, right: 260, bottom: 592 }
  const legend = { left: 8, top: 34, right: 300, bottom: 74 }
  const sized = (root, w, h) => root.querySelectorAll('[data-uct-object-table]').forEach((el) => {
    Object.defineProperty(el, 'offsetWidth', { value: w, configurable: true })
    Object.defineProperty(el, 'offsetHeight', { value: h, configurable: true })
    el.getBoundingClientRect = () => ({ height: h, width: w, top: 0, left: 0 })
  })
  function mountWith(container, tableRoom, more = {}) {
    const frames = []
    const layer = createObjectLayer({
      instanceId: 'n', container, doc: document, insets: { top: 30 },
      raf: (cb) => { frames.push(cb); return frames.length }, cancel: () => {},
      mapping: () => ({ width: 800, height: 600, rightInset: 60, timeToX: () => 0, priceToY: () => 0, pane: null, mainPane: null, tableRoom, ...more }),
    })
    return { layer, flush: () => frames.splice(0).forEach((f) => f()) }
  }
  const styles = (container) => [...container.querySelectorAll('[data-uct-object-table]')]
    .map((el) => [el.getAttribute('data-uct-table-position'), el.style.top, el.style.bottom, el.style.marginTop, el.style.marginBottom, el.getAttribute('data-uct-table-nudged')])

  it('keeps its corner and sits above the lookback buttons, below the legend; a free corner is untouched', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const asked = vi.fn(() => ({ beside: null, marks: [], avoid: [rangeBar, legend] }))
    const one = mountWith(container, asked)
    one.layer.set(state({ id: 1, position: 'bottom_left', cells: cells('a') }, { id: 2, position: 'top_left', cells: cells('b') },
      { id: 3, position: 'top_right', cells: cells('c') }), 's1')
    sized(container, 200, 100)
    one.flush()
    expect(styles(container)).toEqual([
      ['bottom_left', '', `${TABLE_MARGIN}px`, '0px', '30px', '-30'],     // 492..592 → its foot 4 px above the buttons' top (566)
      ['top_left', `${TABLE_MARGIN}px`, '', '40px', '0px', '40'],         // 38..138 → its head 4 px below the legend's foot (74)
      ['top_right', `${TABLE_MARGIN}px`, '', '0px', '0px', null],
    ])
    // asked once: not again on a paint where nothing changed size
    one.layer.repaint(); one.flush()
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it('a table nobody placed is asked again once the labels are written, and stands clear of one at the newest bar', () => {
    const run = (labels) => {
      const container = document.createElement('div')
      document.body.appendChild(container)
      const bars = Array.from({ length: 40 }, (_, i) => ({ x: 10 + i * 18, top: 300, bottom: 304 }))
      const one = mountWith(container, () => ({ beside: null, marks: bars, avoid: [] }), { timeToX: () => 700, priceToY: () => 60 })
      const pen = new Proxy({ measureText: (t) => ({ width: String(t).length * 7 }) }, { get: (o, k) => (k in o ? o[k] : () => {}), set: () => true })
      container.querySelector('canvas').getContext = () => pen
      one.layer.set({ ...state({ id: 1, cells: cells('a'), position: 'auto' }), labels }, 's1')
      sized(container, 200, 100)
      one.flush()
      return container.querySelector('[data-uct-object-table]').getAttribute('data-uct-table-position')
    }
    expect(run([])).toBe('top_right')
    const end = (style) => [{ id: 'l', x: 1, y: 1, text: '+120%', style, color: null, textcolor: '#FFFFFF', size: 'normal' }]
    expect(run([{ ...end('label_center')[0], color: '#2962FF' }])).toBe('bottom_right')      // a body
    expect(run(end('none'))).toBe('bottom_right')                                             // words alone
    expect(run(end('circle'))).toBe('bottom_right')                                           // a shape's words
    expect(run([{ ...end('circle')[0], text: '' }])).toBe('top_right')                        // CONTROL: a shape alone is no words
  })

  it('a rebuilt table keeps its step before the next paint; two at one corner move together', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const one = mountWith(container, () => ({ beside: null, marks: [], avoid: [rangeBar] }))
    const two = state({ id: 1, position: 'bottom_left', cells: cells('a') }, { id: 2, position: 'bottom_left', cells: cells('b') })
    one.layer.set(two, 's1')
    sized(container, 200, 100)
    one.flush()
    expect(styles(container).map((r) => r[4])).toEqual(['30px', '30px'])
    expect(styles(container).map((r) => r[2])).toEqual([`${TABLE_MARGIN}px`, `${TABLE_MARGIN + 100 + TABLE_STACK_GAP}px`])
    one.layer.set({ ...two }, 's1')       // rebuilt (unmeasured in jsdom), no paint yet
    expect(styles(container).map((r) => r[4])).toEqual(['30px', '30px'])
  })

  it('a table nobody placed is not nudged: it chooses its corner as before', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const one = mountWith(container, () => ({ beside: null, marks: [], avoid: [rangeBar, legend] }))
    one.layer.set(state({ id: 1, position: 'auto', cells: cells('a') }), 's1')
    sized(container, 200, 100)
    one.flush()
    const el = container.querySelector('[data-uct-object-table]')
    expect([el.getAttribute('data-uct-table-position'), el.style.marginTop, el.style.marginBottom, el.getAttribute('data-uct-table-nudged')])
      .toEqual(['top_right', '0px', '0px', null])
  })

  it('a host that names no controls leaves every table where it was', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const one = mount(container, 'i1')
    one.layer.set(state({ id: 1, position: 'bottom_left', cells: cells('a') }), 's1')
    sized(container, 200, 100)
    one.flush()
    expect(styles(container)).toEqual([['bottom_left', '', `${TABLE_MARGIN}px`, '0px', '0px', null]])
  })
})

describe('two tables that do not fit above each other', () => {
  /** A layer of 800 x `roomH`, with both tables in one corner of it. */
  const both = (position, roomH, roomW = 800) => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const { layer } = mount(container, 'i1')
    layer.set(state({ id: 1, position, cells: cells('a Window') }, { id: 2, position, cells: cells('b January') }), 's1')
    const root = container.querySelector('[data-uct-table-layer]')
    const size = (h, w = roomW) => { root.getBoundingClientRect = () => ({ height: h, width: w, top: 0, left: 0 }); measure(root); restackTables(container) }
    size(roomH)
    return { container, size }
  }
  const ROOM = 2 * TABLE_MARGIN
  it('⚰️ the second stands beside the first, at the corner\'s own height: no row of it leaves the chart', () => {
    for (const [position, v, side] of [['bottom_right', 'bottom', 'right'], ['top_left', 'top', 'left']]) {
      const { container } = both(position, H.a + H.b + ROOM)
      expect(topOf(container, 'b')[v]).toBe(`${TABLE_MARGIN}px`)
      expect(topOf(container, 'b')[side]).toBe(`${TABLE_MARGIN + 100 + TABLE_STACK_GAP}px`)
      expect(topOf(container, 'a')[side]).toBe(`${TABLE_MARGIN}px`)
      document.body.innerHTML = ''
    }
  })
  it('it goes back under the first when the chart is tall enough again', () => {
    const { container, size } = both('top_right', H.b + ROOM)
    size(H.a + H.b + TABLE_STACK_GAP + ROOM)
    expect(topOf(container, 'b').top).toBe(`${TABLE_MARGIN + H.a + TABLE_STACK_GAP}px`)
    expect(topOf(container, 'b').right).toBe(`${TABLE_MARGIN}px`)
  })
  it('⛔ CONTROLS: a chart too narrow for two columns, and a corner that is centred, stack as they did', () => {
    const narrow = both('top_right', H.b + ROOM, 190)
    expect(topOf(narrow.container, 'b').top).toBe(`${TABLE_MARGIN + H.a + TABLE_STACK_GAP}px`)
    document.body.innerHTML = ''
    const centred = both('top_center', H.b + ROOM)
    expect(topOf(centred.container, 'b').top).toBe(`${TABLE_MARGIN + H.a + TABLE_STACK_GAP}px`)
  })
})
